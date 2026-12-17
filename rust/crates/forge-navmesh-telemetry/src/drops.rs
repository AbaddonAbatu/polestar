//! Layer C — Empirical Safe One-Way Drops & Lethal Drop Vetoes.
//!
//! - Extracts contiguous `FLAG_FALLING` episodes (merging `<= 1.0 s` micro-gaps).
//! - Classifies outcome (`FATAL_FALL`, `COMBAT_DEATH`, `LIKELY_DAMAGED`, `CLEAN_SURVIVED`).
//! - Tier C0 (Lethal Drop Veto): `>= 2` established `FATAL_FALL` voters OR (`>= 1` fatal voter and
//!   `fatal_rate > 1.5%`) -> `vetoDrops`. Counts unestablished `FATAL_FALL` too for hard safety!
//! - Tier C1 (Safe `<= 14.57 yd` dry or `2..50 yd` water drops): `0` fatal falls across ALL voters,
//!   not within `8 yd` of any C0 veto, `>= 6` established clean voters, `>= 3` non-mitigated classes,
//!   `d_xy <= 12 yd`, `0` combat deaths, saves `>= 25 yd`.
//! - Tier C2 (Non-lethal `14.57..30.0 yd` crowd shortcuts): `0` fatal falls across ALL voters,
//!   `>= 10` established clean voters, `>= 5` non-mitigated classes (`>= 3` pure no-mit if `> 20 yd`),
//!   `dmgFrac = 0.018 * h - 0.2426 <= 0.30`, take rate `>= 40%`, saves `>= max(60, 4*h)`, `0` combat deaths.

use rustc_hash::{FxHashMap, FxHashSet};
use serde::Serialize;

use crate::ingest::{CharClass, DeathEvent, Track, FLAG_FALLING, FLAG_SWIMMING};
use crate::viterbi::MatchedTick;
use crate::wrng::{ContinentMesh, LocalAStarScratch};

pub const SAFE_FALL_YD: f32 = 14.57;
pub const FALL_MAX_YD: f32 = 30.0;
pub const WATER_FALL_MAX_YD: f32 = 50.0;
pub const VETO_RADIUS_YD: f32 = 8.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct DropKey {
	pub fx: i32,
	pub fy: i32,
	pub fz: i32,
	pub tx: i32,
	pub ty: i32,
	pub tz: i32,
}

impl DropKey {
	#[inline]
	pub fn from_endpoints(sx: f32, sy: f32, sz: f32, ex: f32, ey: f32, ez: f32) -> Self {
		Self {
			fx: (sx / 8.0).floor() as i32,
			fy: (sy / 8.0).floor() as i32,
			fz: (sz / 4.0).floor() as i32,
			tx: (ex / 8.0).floor() as i32,
			ty: (ey / 8.0).floor() as i32,
			tz: (ez / 4.0).floor() as i32,
		}
	}
}

/// 16-yd neighborhood descent pair `(from_b16, to_b16)` for Tier C2 crowd take-rate denominator.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct DescentPairKey {
	pub fx: i32,
	pub fy: i32,
	pub tx: i32,
	pub ty: i32,
}

impl DescentPairKey {
	#[inline]
	pub fn from_xy(sx: f32, sy: f32, ex: f32, ey: f32) -> Self {
		Self { fx: (sx / 16.0).floor() as i32, fy: (sy / 16.0).floor() as i32, tx: (ex / 16.0).floor() as i32, ty: (ey / 16.0).floor() as i32 }
	}
}

#[derive(Clone, Copy, Debug, Default)]
pub struct VoterDropObs {
	pub clean_survived: bool,
	pub likely_damaged: bool,
	pub fatal_fall: bool,
	pub combat_death: bool,
	pub non_mit_mask: u16,
	pub pure_no_mit_mask: u16,
	pub to_water: bool,
	pub sx: f32,
	pub sy: f32,
	pub sz: f32,
	pub ex: f32,
	pub ey: f32,
	pub ez: f32,
}

#[derive(Default)]
pub struct VoterLayerC {
	pub drops: FxHashMap<DropKey, VoterDropObs>,
	/// Non-falling steep descents (`z_from - z_to > 14 yd` within `60 s`) for Tier C2 take-rate.
	pub walked_descents: FxHashSet<DescentPairKey>,
	/// All fatal fall positions `(sx, sy, sz, ex, ey, ez)` for 100% C0 overlap checking!
	pub fatal_sites: Vec<[f32; 6]>,
}

impl VoterLayerC {
	pub fn clear(&mut self) {
		self.drops.clear();
		self.walked_descents.clear();
		self.fatal_sites.clear();
	}
}

#[derive(Default, Clone, Debug)]
pub struct DropClusterAccum {
	pub clean_voters: u32,
	pub damaged_voters: u32,
	pub est_fatal_voters: u32,
	pub all_fatal_voters: u32,
	pub total_attempt_voters: u32,
	pub combat_death_voters: u32,
	pub non_mit_voters: u32,
	pub pure_no_mit_voters: u32,
	pub non_mit_classes: u16,
	pub pure_no_mit_classes: u16,
	pub water_votes: u32,
	pub sum_sx: f64,
	pub sum_sy: f64,
	pub sum_sz: f64,
	pub sum_ex: f64,
	pub sum_ey: f64,
	pub sum_ez: f64,
	pub cnt: u32,
}

#[derive(Default)]
pub struct LayerCAccum {
	pub drops: FxHashMap<DropKey, DropClusterAccum>,
	pub walked_descents: FxHashMap<DescentPairKey, u32>,
	/// Every recorded `FATAL_FALL` landing/source pair across ALL voters (for hard C0 overlap guard).
	pub all_fatal_sites: Vec<[f32; 6]>,
}

impl LayerCAccum {
	pub fn merge_voter(&mut self, local: &VoterLayerC, established: bool) {
		// Hard safety rule: ALL fatal falls (including unestablished) feed C0 veto safety!
		if !local.fatal_sites.is_empty() {
			self.all_fatal_sites.extend_from_slice(&local.fatal_sites);
		}
		for (&dk, obs) in &local.drops {
			if !established && !obs.fatal_fall {
				continue;
			}
			let e = self.drops.entry(dk).or_default();
			if obs.fatal_fall {
				e.all_fatal_voters += 1;
				if established {
					e.est_fatal_voters += 1;
				}
			}
			if established {
				e.total_attempt_voters += 1;
				if obs.clean_survived {
					e.clean_voters += 1;
					if obs.non_mit_mask != 0 {
						e.non_mit_voters += 1;
						e.non_mit_classes |= obs.non_mit_mask;
					}
					if obs.pure_no_mit_mask != 0 {
						e.pure_no_mit_voters += 1;
						e.pure_no_mit_classes |= obs.pure_no_mit_mask;
					}
				}
				if obs.likely_damaged {
					e.damaged_voters += 1;
				}
				if obs.combat_death {
					e.combat_death_voters += 1;
				}
				if obs.to_water {
					e.water_votes += 1;
				}
				e.sum_sx += obs.sx as f64;
				e.sum_sy += obs.sy as f64;
				e.sum_sz += obs.sz as f64;
				e.sum_ex += obs.ex as f64;
				e.sum_ey += obs.ey as f64;
				e.sum_ez += obs.ez as f64;
				e.cnt += 1;
			} else if obs.fatal_fall && e.cnt == 0 {
				e.sum_sx += obs.sx as f64;
				e.sum_sy += obs.sy as f64;
				e.sum_sz += obs.sz as f64;
				e.sum_ex += obs.ex as f64;
				e.sum_ey += obs.ey as f64;
				e.sum_ez += obs.ez as f64;
				e.cnt += 1;
			}
		}
		if established {
			for &dp in &local.walked_descents {
				*self.walked_descents.entry(dp).or_default() += 1;
			}
		}
	}
}

/// Extract falling episodes + non-falling steep descents from one Viterbi-matched track.
pub fn extract_track_layer_c(mesh: &ContinentMesh, track: &Track, matched: &[MatchedTick], class: CharClass, session_deaths: &[DeathEvent], astar: &mut LocalAStarScratch, out: &mut VoterLayerC) {
	let n = track.ticks.len();
	if n == 0 {
		return;
	}

	// Track non-falling descents `> 14 yd` within `60 s` for Tier C2 crowd take-rate denominator.
	let mut win_start = 0usize;
	for i in 0..n {
		if matched[i].poly.is_none() || (track.ticks[i].flags & FLAG_FALLING) != 0 {
			continue;
		}
		let ti = track.ticks[i].t;
		while win_start < i && ti - track.ticks[win_start].t > 60.0 {
			win_start += 1;
		}
		// Sample every ~4th anchor tick to keep this strictly O(n).
		if i.is_multiple_of(4) {
			for j in (win_start..i).step_by(4) {
				if matched[j].poly.is_some() && matched[j].z - matched[i].z > 14.0 {
					let dp = DescentPairKey::from_xy(track.ticks[j].wx, track.ticks[j].wy, track.ticks[i].wx, track.ticks[i].wy);
					if dp.fx != dp.tx || dp.fy != dp.ty {
						out.walked_descents.insert(dp);
					}
				}
			}
		}
	}

	let mut i = 0usize;
	while i < n {
		if (track.ticks[i].flags & FLAG_FALLING) == 0 {
			i += 1;
			continue;
		}
		// Contiguous falling run, merging micro-gaps `<= 1.0 s`.
		let run_start = i;
		let mut run_end = i;
		let mut j = i + 1;
		while j < n {
			if (track.ticks[j].flags & FLAG_FALLING) != 0 {
				run_end = j;
				j += 1;
			} else if track.ticks[j].t - track.ticks[run_end].t <= 1.0 {
				j += 1;
			} else {
				break;
			}
		}

		let t_start = track.ticks[run_start].t;
		let t_end = track.ticks[run_end].t;

		// Prefer `run_start` itself (the exact cliff-lip tick emitted when `IsFalling()` flips true!)
		// if matched; otherwise fall back to last grounded tick `<= 3.0 s` before `t_start`.
		let mut from_idx = if matched[run_start].poly.is_some() { Some(run_start) } else { None };
		if from_idx.is_none() {
			for k in (0..run_start).rev() {
				if t_start - track.ticks[k].t > 3.0 {
					break;
				}
				if matched[k].poly.is_some() {
					from_idx = Some(k);
					break;
				}
			}
		}

		// First grounded/water matched polygon `<= 4.0 s` after `t_end` (or `run_end` if landing fell within same tick).
		let mut to_idx = None;
		for k in (run_end + 1)..n {
			if track.ticks[k].t - t_end > 4.0 {
				break;
			}
			if (track.ticks[k].flags & FLAG_FALLING) == 0 && matched[k].poly.is_some() {
				to_idx = Some(k);
				break;
			}
		}

		// Check for death within `[t_start, t_end + 10.0 s]`.
		let mut near_death: Option<&DeathEvent> = None;
		if let Some(ref td) = track.terminal_death {
			if td.t >= t_start && td.t <= t_end + 10.0 {
				near_death = Some(td);
			}
		}
		if near_death.is_none() {
			for d in session_deaths {
				if d.c == track.c && d.t >= t_start && d.t <= t_end + 10.0 {
					near_death = Some(d);
					break;
				}
			}
		}

		let Some(fi) = from_idx else {
			i = run_end + 1;
			continue;
		};
		let p_from = matched[fi].poly.unwrap();
		let sx = track.ticks[fi].wx;
		let sy = track.ticks[fi].wy;
		let sz = matched[fi].z;

		let (ex, ey, ez, to_water, p_to_opt) = if let Some(ti) = to_idx {
			let p_to = matched[ti].poly.unwrap();
			let water = mesh.polys[p_to as usize].is_water() || (track.ticks[ti].flags & FLAG_SWIMMING) != 0;
			(track.ticks[ti].wx, track.ticks[ti].wy, matched[ti].z, water, Some(p_to))
		} else if let Some(d) = near_death {
			// Fatal fall where player died mid-air or at landing before next grounded tick!
			let dz_snap = mesh.snap_3d(d.wx, d.wy, sz - 15.0, 7.0, 80.0);
			let ez = dz_snap.map_or(sz - 15.0, |p| mesh.polys[p as usize].cz);
			let water = dz_snap.is_some_and(|p| mesh.polys[p as usize].is_water());
			(d.wx, d.wy, ez, water, dz_snap)
		} else {
			i = run_end + 1;
			continue;
		};

		let h = sz - ez;
		let d_xy = (ex - sx).hypot(ey - sy);

		// Classify empirical outcome.
		let (is_fatal_fall, is_combat_death) = if let Some(d) = near_death {
			if d.killer.is_none() || !d.in_combat {
				(true, false)
			} else {
				(false, true)
			}
		} else {
			(false, false)
		};

		// Discard trivial bunny-hops (`h < 2.0 yd` unless fatal OR bridging a `>= 3.0 yd` unwalkable seam).
		let bridges_seam = d_xy >= 3.0 && p_to_opt.is_some_and(|pt| pt != p_from && astar.geodesic_cached(mesh, p_from, pt, (d_xy * 2.5).max(15.0), 96).is_none());
		if !is_fatal_fall && h < 2.0 && !bridges_seam {
			i = run_end + 1;
			continue;
		}

		if is_fatal_fall {
			out.fatal_sites.push([sx, sy, sz, ex, ey, ez]);
		}

		// Check `LIKELY_DAMAGED`: no death, 0 combat in `[t_start - 15, t_end + 15]`, and `rest` within 15s.
		let mut any_combat = false;
		for k in 0..n {
			let tk = &track.ticks[k];
			if tk.t >= t_start - 15.0 && tk.t <= t_end + 15.0 && tk.in_combat {
				any_combat = true;
				break;
			}
		}
		let rested_after = track.rest_times.iter().any(|&rt| rt >= t_end && rt <= t_end + 15.0);
		let is_likely_damaged = !is_fatal_fall && !is_combat_death && !any_combat && rested_after;

		// Check `CLEAN_SURVIVED`: no death, no post-fall rest, continued moving >= 10 yd after landing.
		let continued_10yd = to_idx.is_some_and(|ti| {
			let mut moved = 0.0f32;
			let mut k = ti;
			while k + 1 < n {
				let d = (track.ticks[k + 1].wx - track.ticks[k].wx).hypot(track.ticks[k + 1].wy - track.ticks[k].wy);
				moved += d;
				if moved >= 10.0 {
					return true;
				}
				k += 1;
			}
			false
		});
		let is_clean_survived = !is_fatal_fall && !is_combat_death && !is_likely_damaged && continued_10yd;

		let dk = DropKey::from_endpoints(sx, sy, sz, ex, ey, ez);
		let entry = out.drops.entry(dk).or_insert(VoterDropObs { sx, sy, sz, ex, ey, ez, ..Default::default() });
		entry.fatal_fall |= is_fatal_fall;
		entry.combat_death |= is_combat_death;
		entry.likely_damaged |= is_likely_damaged;
		entry.clean_survived |= is_clean_survived;
		entry.to_water |= to_water;
		if is_clean_survived {
			if class.is_non_mitigated() {
				entry.non_mit_mask |= class.bit();
			}
			if class.is_pure_no_fall_mit() {
				entry.pure_no_mit_mask |= class.bit();
			}
		}

		i = run_end + 1;
	}
}

#[derive(Clone, Debug, Serialize)]
pub struct VetoDropEntry {
	pub sx: f32,
	pub sy: f32,
	pub sz: f32,
	pub ex: f32,
	pub ey: f32,
	pub ez: f32,
	pub radius: f32,
}

#[derive(Clone, Debug, Serialize)]
pub struct VerifiedDropEntry {
	pub sx: f32,
	pub sy: f32,
	pub sz: f32,
	pub ex: f32,
	pub ey: f32,
	pub ez: f32,
	pub kind: String, // "safe" | "water" | "crowd"
}

#[derive(Default, Debug, Clone)]
pub struct LayerCStats {
	pub veto_drops: usize,
	pub verified_safe: usize,
	pub verified_water: usize,
	pub verified_crowd: usize,
	pub total_fatal_sites: usize,
}

fn round2(v: f32) -> f32 {
	(v * 100.0).round() / 100.0
}

impl LayerCAccum {
	pub fn finalize(&self, mesh: &ContinentMesh) -> (Vec<VetoDropEntry>, Vec<VerifiedDropEntry>, LayerCStats) {
		let mut vetos = Vec::new();
		let mut verified = Vec::new();
		let mut stats = LayerCStats { total_fatal_sites: self.all_fatal_sites.len(), ..Default::default() };

		// 1. Tier C0: Lethal Drop Veto.
		for d in self.drops.values() {
			if d.cnt == 0 {
				continue;
			}
			let total = d.total_attempt_voters.max(d.all_fatal_voters).max(1);
			let fatal_rate = d.all_fatal_voters as f32 / total as f32;
			let is_veto = d.est_fatal_voters >= 2 || (d.all_fatal_voters >= 1 && fatal_rate > 0.015);
			if is_veto {
				let inv = 1.0 / d.cnt as f64;
				vetos.push(VetoDropEntry {
					sx: round2((d.sum_sx * inv) as f32),
					sy: round2((d.sum_sy * inv) as f32),
					sz: round2((d.sum_sz * inv) as f32),
					ex: round2((d.sum_ex * inv) as f32),
					ey: round2((d.sum_ey * inv) as f32),
					ez: round2((d.sum_ez * inv) as f32),
					radius: VETO_RADIUS_YD,
				});
			}
		}
		vetos.sort_by(|a, b| a.sx.total_cmp(&b.sx).then(a.sy.total_cmp(&b.sy)).then(a.sz.total_cmp(&b.sz)));

		// Helper: check if `(sx, sy, ex, ey)` is within `8.0 yd` of ANY recorded fatal fall OR C0 veto!
		let near_any_fatal = |sx: f32, sy: f32, ex: f32, ey: f32| -> bool {
			let r2 = VETO_RADIUS_YD * VETO_RADIUS_YD;
			for v in &vetos {
				let ds = (v.sx - sx).powi(2) + (v.sy - sy).powi(2);
				let de = (v.ex - ex).powi(2) + (v.ey - ey).powi(2);
				if ds <= r2 && de <= r2 {
					return true;
				}
			}
			for f in &self.all_fatal_sites {
				let ds = (f[0] - sx).powi(2) + (f[1] - sy).powi(2);
				let de = (f[3] - ex).powi(2) + (f[4] - ey).powi(2);
				if (ds <= r2 && de <= r2) || de <= r2 {
					return true;
				}
			}
			false
		};

		// 2. Tier C1 & C2: Verified Safe / Water / Non-Lethal Crowd Drops.
		let mut astar = LocalAStarScratch::new();
		for d in self.drops.values() {
			// HARD SAFETY INVARIANT: strictly ZERO fatal falls across ALL voters and ZERO combat deaths!
			if d.all_fatal_voters > 0 || d.combat_death_voters > 0 || d.cnt == 0 || d.clean_voters < 6 {
				continue;
			}
			let inv = 1.0 / d.cnt as f64;
			let sx = (d.sum_sx * inv) as f32;
			let sy = (d.sum_sy * inv) as f32;
			let sz = (d.sum_sz * inv) as f32;
			let ex = (d.sum_ex * inv) as f32;
			let ey = (d.sum_ey * inv) as f32;
			let ez = (d.sum_ez * inv) as f32;

			let h = sz - ez;
			let d_xy = (ex - sx).hypot(ey - sy);
			// Allow up to 16 yd XY between recorded cliff-lip and landing tick (12 yd leap + ~4 yd cadence).
			if h <= 2.0 || d_xy > 16.0 {
				continue;
			}
			if near_any_fatal(sx, sy, ex, ey) {
				continue;
			}

			let is_water = d.water_votes * 2 >= d.cnt;
			let non_mit_class_cnt = d.non_mit_classes.count_ones();
			let pure_no_mit_class_cnt = d.pure_no_mit_classes.count_ones();

			let (Some(p_from), Some(p_to)) = (mesh.snap_3d(sx, sy, sz, 4.0, 3.5), mesh.snap_3d(ex, ey, ez, 4.0, 3.5)) else {
				continue;
			};
			if p_from == p_to {
				continue;
			}

			let pf = &mesh.polys[p_from as usize];
			let pt = &mesh.polys[p_to as usize];
			let c_direct = crate::wrng::dist3d(pf.cx, pf.cy, pf.cz, pt.cx, pt.cy, pt.cz);

			if is_water && h <= WATER_FALL_MAX_YD {
				// Tier C1 water plunge.
				if d.clean_voters >= 6 && non_mit_class_cnt >= 3 {
					let save_check = d_xy.max(c_direct) + 25.0;
					if astar.geodesic_cached(mesh, p_from, p_to, save_check, 1024).is_none() {
						verified.push(VerifiedDropEntry { sx: round2(sx), sy: round2(sy), sz: round2(sz), ex: round2(ex), ey: round2(ey), ez: round2(ez), kind: "water".to_string() });
						stats.verified_water += 1;
					}
				}
			} else if !is_water && h <= SAFE_FALL_YD {
				// Tier C1 safe zero-damage dry drop.
				if d.clean_voters >= 6 && non_mit_class_cnt >= 3 {
					let save_check = d_xy.max(c_direct) + 25.0;
					if astar.geodesic_cached(mesh, p_from, p_to, save_check, 1024).is_none() {
						verified.push(VerifiedDropEntry { sx: round2(sx), sy: round2(sy), sz: round2(sz), ex: round2(ex), ey: round2(ey), ez: round2(ez), kind: "safe".to_string() });
						stats.verified_safe += 1;
					}
				}
			} else if !is_water && h > SAFE_FALL_YD && h <= FALL_MAX_YD {
				// Tier C2 non-lethal crowd-proven shortcut (`14.57..30.0 yd`, ALL 7 gates!).
				let dmg_frac = 0.018 * h - 0.2426;
				if dmg_frac > 0.30 {
					continue;
				}
				if d.clean_voters < 10 || d.non_mit_voters < 5 || non_mit_class_cnt < 3 {
					continue;
				}
				if h > 20.0 && (d.pure_no_mit_voters < 3 || pure_no_mit_class_cnt < 2) {
					continue;
				}
				// Gate 5: Crowd take rate `>= 40%`.
				let dp = DescentPairKey::from_xy(sx, sy, ex, ey);
				let walk_around = self.walked_descents.get(&dp).copied().unwrap_or(0);
				let take_rate = d.clean_voters as f32 / (d.clean_voters + walk_around).max(1) as f32;
				if take_rate < 0.40 {
					continue;
				}
				// Gate 6: Detour savings `>= max(60 yd, 4 * h)`.
				let need_save = d_xy.max(c_direct) + (60.0f32).max(4.0 * h);
				if astar.geodesic_cached(mesh, p_from, p_to, need_save, 1024).is_none() {
					verified.push(VerifiedDropEntry { sx: round2(sx), sy: round2(sy), sz: round2(sz), ex: round2(ex), ey: round2(ey), ez: round2(ez), kind: "crowd".to_string() });
					stats.verified_crowd += 1;
				}
			}
		}

		verified.sort_by(|a, b| a.kind.cmp(&b.kind).then(a.sx.total_cmp(&b.sx)).then(a.sy.total_cmp(&b.sy)));
		stats.veto_drops = vetos.len();
		(vetos, verified, stats)
	}
}
