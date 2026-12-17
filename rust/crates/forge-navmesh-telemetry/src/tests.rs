//! Unit tests for Stage T0, Stage T1 3D Viterbi, Undercity `indoors==false` neutrality,
//! Layers A–E quorum & anti-poisoning rules, and Privacy Firewall assertions.

use rustc_hash::{FxHashMap, FxHashSet};

use crate::desire::{tier_from_voters, DesireAccum};
use crate::drops::{extract_track_layer_c, LayerCAccum, VoterLayerC};
use crate::export::{scan_text_for_privacy, MapOverlay, TelemetryOverlayFile};
use crate::floors::{extract_track_layer_e, LayerEAccum, VoterLayerE};
use crate::hazards::{point_hits_hazard, HazardCellAccum, HazardCellKey, LayerDAccum};
use crate::ingest::{is_holdout_key, CharClass, DeathEvent, Track, TrackTick, FLAG_FALLING, FLAG_INDOORS, FLAG_MOUNTED};
use crate::qa_stitch::{extract_track_layer_b, LayerBAccum, VoterLayerB};
use crate::refdata::{PointIndex2D, RefData};
use crate::viterbi::{emission_log_prob, match_track, MatchedTick, ViterbiConfig, ViterbiScratch};
use crate::wrng::{CandidatePoly, ContinentMesh, Poly, TileMeta, AREA_BODEN, POLY_FLAG_INDOOR, TILE_SIDE};

/// Build a small synthetic 3D navmesh with arbitrary rectangular horizontal quads and explicit adjacency.
fn make_synthetic_mesh(
	quads: &[(f32, f32, f32, f32, f32, bool, u16)], // (x0, x1, y0, y1, z, indoor, wmo_id)
	edges: &[(u32, u32)],
) -> ContinentMesh {
	let orig_wx = -100.0f32;
	let orig_wy = -100.0f32;
	let mut verts = Vec::new();
	let mut poly_verts = Vec::new();
	let mut polys = Vec::new();

	let mut adj: Vec<Vec<u32>> = vec![Vec::new(); quads.len()];
	for &(u, v) in edges {
		adj[u as usize].push(v);
		adj[v as usize].push(u);
	}
	let mut nbrs = Vec::new();

	for (pi, &(x0, x1, y0, y1, z, indoor, wmo_id)) in quads.iter().enumerate() {
		let vo = poly_verts.len() as u32;
		let base_v = verts.len() as u32;
		verts.push([x0, y0, z]);
		verts.push([x1, y0, z]);
		verts.push([x1, y1, z]);
		verts.push([x0, y1, z]);
		poly_verts.extend_from_slice(&[base_v, base_v + 1, base_v + 2, base_v + 3]);

		let no = nbrs.len() as u32;
		adj[pi].sort_unstable();
		adj[pi].dedup();
		nbrs.extend_from_slice(&adj[pi]);

		polys.push(Poly {
			cx: 0.5 * (x0 + x1),
			cy: 0.5 * (y0 + y1),
			cz: z,
			vert_off: vo,
			nbr_off: no,
			tile_idx: 0,
			raw_poly_idx: pi as u16,
			wmo_area_id: wmo_id,
			vert_cnt: 4,
			nbr_cnt: adj[pi].len() as u8,
			area: AREA_BODEN,
			flags: if indoor { POLY_FLAG_INDOOR } else { 0 },
		});
	}

	// Place everything into tile (0, 0) covering [-100..-46.67] x [-100..-46.67] (or wide tile).
	let tile_w = 200.0f32;
	let tile_h = 200.0f32;
	let mut buckets: [Vec<u32>; 64] = std::array::from_fn(|_| Vec::new());
	for (pi, &(x0, x1, y0, y1, _, _, _)) in quads.iter().enumerate() {
		let gx0 = ((y0 - orig_wy) / (tile_w / 8.0)).floor().clamp(0.0, 7.0) as usize;
		let gx1 = ((y1 - orig_wy) / (tile_w / 8.0)).floor().clamp(0.0, 7.0) as usize;
		let gy0 = ((x0 - orig_wx) / (tile_h / 8.0)).floor().clamp(0.0, 7.0) as usize;
		let gy1 = ((x1 - orig_wx) / (tile_h / 8.0)).floor().clamp(0.0, 7.0) as usize;
		for gx in gx0..=gx1 {
			for gy in gy0..=gy1 {
				buckets[gx * 8 + gy].push(pi as u32);
			}
		}
	}
	let mut sg_off = Vec::with_capacity(65);
	let mut sg_polys = Vec::new();
	let mut mf_mask = 0u64;
	for (c8, b) in buckets.iter_mut().enumerate() {
		sg_off.push(sg_polys.len() as u32);
		b.sort_unstable_by(|&a, &c| polys[a as usize].cz.total_cmp(&polys[c as usize].cz));
		if b.len() > 1 {
			let z0 = polys[b[0] as usize].cz;
			let z1 = polys[*b.last().unwrap() as usize].cz;
			if z1 - z0 > 2.5 {
				mf_mask |= 1u64 << c8;
			}
		}
		sg_polys.extend_from_slice(b);
	}
	sg_off.push(sg_polys.len() as u32);

	let mut tile_lookup = FxHashMap::default();
	tile_lookup.insert((0, 0), 0);

	ContinentMesh {
		map_id: 0,
		orig_wx,
		orig_wy,
		orig_wz: -100.0,
		tile_width: tile_w,
		tile_height: tile_h,
		tiles: vec![TileMeta { tx: 0, ty: 0, poly_start: 0, poly_end: polys.len() as u32, sg_off_base: 0, multi_floor_mask: mf_mask }],
		tile_lookup,
		verts,
		poly_verts,
		polys,
		nbrs,
		sg_off,
		sg_polys,
		wrng_lifts: Vec::new(),
	}
}

fn blank_refdata() -> RefData {
	RefData {
		frames: FxHashMap::default(),
		era_frames: FxHashMap::default(),
		zone_names: FxHashMap::default(),
		spawnz: FxHashMap::default(),
		named_wmo_areas: FxHashSet::default(),
		subzone_to_wmo: FxHashMap::default(),
		portal_lift_excl: PointIndex2D::default(),
		stationary_npc_excl: PointIndex2D::default(),
	}
}

fn make_tick(t: f32, wx: f32, wy: f32, flags: u8, npc_z: Option<f32>) -> TrackTick {
	TrackTick {
		t,
		wx,
		wy,
		real_z: None,
		ui_map_id: 1458,
		flags,
		speed: Some(7.0),
		level: 24,
		wmo_start: 0,
		wmo_len: 0,
		npc_anchor_z: npc_z,
		npc_anchor_id: None,
		busy_mask: 0,
		in_combat: false,
		dist_from_step: 50.0,
	}
}

#[test]
fn test_viterbi_multifloor_synthetic_stack() {
	// 3 stacked horizontal corridors along X in [0..40], Y in [0..10]:
	// Floor 0 (z = 0.0, outdoor): polys 0, 1, 2
	// Floor 1 (z = 12.0, indoor): polys 3, 4, 5
	// Floor 2 (z = 26.0, roof):   polys 6, 7, 8
	// Notice NO vertical edges between floors -> Viterbi must lock onto Floor 1 from an NPC anchor
	// at tick 1 AND propagate Floor 1 backward to tick 0 and forward to tick 2!
	let quads = vec![
		(0.0, 15.0, 0.0, 10.0, 0.0, false, 100),
		(15.0, 30.0, 0.0, 10.0, 0.0, false, 100),
		(30.0, 45.0, 0.0, 10.0, 0.0, false, 100),
		(0.0, 15.0, 0.0, 10.0, 12.0, true, 200),
		(15.0, 30.0, 0.0, 10.0, 12.0, true, 200),
		(30.0, 45.0, 0.0, 10.0, 12.0, true, 200),
		(0.0, 15.0, 0.0, 10.0, 26.0, false, 300),
		(15.0, 30.0, 0.0, 10.0, 26.0, false, 300),
		(30.0, 45.0, 0.0, 10.0, 26.0, false, 300),
	];
	let edges = vec![(0, 1), (1, 2), (3, 4), (4, 5), (6, 7), (7, 8)];
	let mesh = make_synthetic_mesh(&quads, &edges);

	let track = Track {
		c: 0,
		ticks: vec![
			make_tick(0.0, 7.0, 5.0, 0, None),
			make_tick(2.0, 22.0, 5.0, FLAG_INDOORS, Some(12.2)), // NPC anchor on Floor 1
			make_tick(4.0, 37.0, 5.0, 0, None),
		],
		npc_windows: Vec::new(),
		rest_times: Vec::new(),
		terminal_death: None,
		ended_by_teleport: false,
	};

	let mut scratch = ViterbiScratch::new();
	let mut out = Vec::new();
	match_track(&mesh, &track, &[], None, ViterbiConfig::default(), &mut scratch, &mut out);

	assert_eq!(out.len(), 3);
	assert_eq!(out[0].poly, Some(3), "should propagate Floor 1 backward to tick 0");
	assert_eq!(out[1].poly, Some(4), "should anchor on Floor 1 at tick 1");
	assert_eq!(out[2].poly, Some(5), "should propagate Floor 1 forward to tick 2");
	assert!((out[1].z - 12.0).abs() < 0.1);
}

#[test]
fn test_undercity_indoors_false_strictly_neutral() {
	// Undercity reports `IsIndoors() == false` on 100% of ticks even underground (`z = -42.6`).
	// Verify `emission_log_prob` gives IDENTICAL score for `indoor=true` vs `indoor=false` when `flags == 0`!
	let tick = make_tick(0.0, 10.0, 5.0, 0, None);
	let covered = CandidatePoly { poly_idx: 0, dist_xy: 0.0, z: -42.6, indoor: true, water: false, steep: false, wmo_area_id: 1497, near_water: false };
	let exposed = CandidatePoly { poly_idx: 1, dist_xy: 0.0, z: 62.5, indoor: false, water: false, steep: false, wmo_area_id: 153, near_water: false };

	let cfg = ViterbiConfig::default();
	let e_cov = emission_log_prob(&tick, &covered, &[], None, 0, 2, cfg);
	let e_exp = emission_log_prob(&tick, &exposed, &[], None, 0, 2, cfg);
	assert!((e_cov - e_exp).abs() < 1e-6, "indoors==false MUST be strictly neutral (got covered={e_cov}, exposed={e_exp})");

	// With Trade Quarter WMO subzone active (`1497`), underground covered floor wins cleanly even with `indoors == false`!
	let e_cov_wmo = emission_log_prob(&tick, &covered, &[1497], None, 0, 2, cfg);
	let e_exp_wmo = emission_log_prob(&tick, &exposed, &[1497], None, 0, 2, cfg);
	assert!(e_cov_wmo > e_exp_wmo + 7.0);

	// Conversely, when `flags == FLAG_INDOORS`, covered gets +2.5 and exposed gets -3.5 (+6.0 delta).
	let tick_in = make_tick(0.0, 10.0, 5.0, FLAG_INDOORS, None);
	let e_cov_in = emission_log_prob(&tick_in, &covered, &[], None, 0, 2, cfg);
	let e_exp_in = emission_log_prob(&tick_in, &exposed, &[], None, 0, 2, cfg);
	assert!((e_cov_in - e_exp_in - 6.0).abs() < 1e-5);
}

#[test]
fn test_antipoisoning_sybil_and_class_filters() {
	// Disconnected 6 yd gap between poly 0 (x: 0..10) and poly 1 (x: 16..26) at same Z = 10.0.
	let quads = vec![(0.0, 10.0, 0.0, 10.0, 10.0, false, 0), (16.0, 26.0, 0.0, 10.0, 10.0, false, 0)];
	let mesh = make_synthetic_mesh(&quads, &[]);
	let refdata = blank_refdata();

	let make_crossing = |fwd: bool, mounted: bool| -> (Track, Vec<MatchedTick>) {
		let flags = if mounted { FLAG_MOUNTED } else { 0 };
		let (x0, x1, p0, p1) = if fwd { (8.0, 18.0, 0, 1) } else { (18.0, 8.0, 1, 0) };
		let mut t0 = make_tick(0.0, x0, 5.0, flags, None);
		let mut t1 = make_tick(1.5, x1, 5.0, flags, None);
		t0.speed = Some(if mounted { 14.0 } else { 7.0 });
		t1.speed = Some(if mounted { 14.0 } else { 7.0 });
		let tr = Track { c: 0, ticks: vec![t0, t1], npc_windows: Vec::new(), rest_times: Vec::new(), terminal_death: None, ended_by_teleport: false };
		let mt = vec![
			MatchedTick { poly: Some(p0), z: 10.0, dist_xy: 0.0, stack_size: 1, gap_from_prev: false, fall_from_prev: false },
			MatchedTick { poly: Some(p1), z: 10.0, dist_xy: 0.0, stack_size: 1, gap_from_prev: true, fall_from_prev: false },
		];
		(tr, mt)
	};

	let mut astar = crate::wrng::LocalAStarScratch::new();

	// Case 1: 20 unestablished Sybil voters cross both ways -> MUST produce 0 stitches!
	let mut acc_sybil = LayerBAccum::default();
	for v_id in 0..20u32 {
		let mut local = VoterLayerB::default();
		for fwd in [true, false] {
			let (tr, mt) = make_crossing(fwd, false);
			extract_track_layer_b(&mesh, &tr, &mt, CharClass::Warrior, &[], &refdata, &mut astar, &mut local);
		}
		acc_sybil.merge_voter(v_id, &local, false); // NOT established!
	}
	let (st_sybil, _, _, _, _) = acc_sybil.finalize(&mesh, &refdata);
	assert_eq!(st_sybil.len(), 0, "unestablished Sybil voters must never auto-stitch");

	// Case 2: 6 established MAGE-ONLY voters cross both ways -> MUST fail `classes >= 3`!
	let mut acc_mage = LayerBAccum::default();
	for v_id in 0..6u32 {
		let mut local = VoterLayerB::default();
		for fwd in [true, false] {
			let (tr, mt) = make_crossing(fwd, false);
			extract_track_layer_b(&mesh, &tr, &mt, CharClass::Mage, &[], &refdata, &mut astar, &mut local);
		}
		acc_mage.merge_voter(v_id, &local, true);
	}
	let (st_mage, _, _, _, _) = acc_mage.finalize(&mesh, &refdata);
	assert_eq!(st_mage.len(), 0, "single-class Mage voters must fail >=3 classes gate");

	// Case 3: 5 established voters across 5 classes, unmounted, 0 deaths -> MUST PASS auto-stitch!
	let classes = [CharClass::Warrior, CharClass::Hunter, CharClass::Rogue, CharClass::Shaman, CharClass::Druid];
	let mut acc_good = LayerBAccum::default();
	for (v_id, &cls) in classes.iter().enumerate() {
		let mut local = VoterLayerB::default();
		for fwd in [true, false] {
			let (tr, mt) = make_crossing(fwd, false);
			extract_track_layer_b(&mesh, &tr, &mt, cls, &[], &refdata, &mut astar, &mut local);
		}
		acc_good.merge_voter(v_id as u32, &local, true);
	}
	let (st_good, _, _, _, _) = acc_good.finalize(&mesh, &refdata);
	assert_eq!(st_good.len(), 1, "5 bidir established voters across 5 classes must auto-stitch");

	// Case 4: Same 5 voters, but within 20 yd of a portal -> MUST REJECT!
	let mut ref_portal = blank_refdata();
	ref_portal.portal_lift_excl.insert(0, 12.0, 5.0);
	let (st_portal, _, _, _, _) = acc_good.finalize(&mesh, &ref_portal);
	assert_eq!(st_portal.len(), 0, "gap within 20 yd of portal must never auto-stitch");
}

#[test]
fn test_layer_c_drop_safety_and_class_filter() {
	// Drop of 20.0 yd (Tier C2 range `14.57..30.0`): poly 0 at z = 30.0, poly 1 at z = 10.0, disconnected.
	let quads = vec![(0.0, 10.0, 0.0, 10.0, 30.0, false, 0), (12.0, 40.0, 0.0, 10.0, 10.0, false, 0)];
	let mesh = make_synthetic_mesh(&quads, &[]);
	let mut astar = crate::wrng::LocalAStarScratch::new();

	let mut run_drop = |acc: &mut LayerCAccum, cls: CharClass, established: bool, fatal: bool| {
		let mut local = VoterLayerC::default();
		let death = fatal.then_some(DeathEvent {
			t: 2.5,
			c: 0,
			ui_map_id: 1413,
			wx: 15.0,
			wy: 5.0,
			in_combat: false,
			killer: None,
			killer_lvl: None,
			killer_elite: false,
			player_lvl: 20,
			after_falling_10s: true,
		});
		let deaths: Vec<DeathEvent> = death.into_iter().collect();
		let tr = Track {
			c: 0,
			ticks: vec![
				make_tick(0.0, 5.0, 5.0, 0, None),
				make_tick(1.0, 10.0, 5.0, FLAG_FALLING, None),
				make_tick(2.0, 15.0, 5.0, 0, None),
				make_tick(4.0, 30.0, 5.0, 0, None), // continued >= 10 yd
			],
			npc_windows: Vec::new(),
			rest_times: Vec::new(),
			terminal_death: death,
			ended_by_teleport: false,
		};
		let mt = vec![
			MatchedTick { poly: Some(0), z: 30.0, dist_xy: 0.0, stack_size: 1, gap_from_prev: false, fall_from_prev: false },
			MatchedTick { poly: Some(0), z: 30.0, dist_xy: 0.0, stack_size: 1, gap_from_prev: false, fall_from_prev: false },
			MatchedTick { poly: Some(1), z: 10.0, dist_xy: 0.0, stack_size: 1, gap_from_prev: false, fall_from_prev: true },
			MatchedTick { poly: Some(1), z: 10.0, dist_xy: 0.0, stack_size: 1, gap_from_prev: false, fall_from_prev: false },
		];
		extract_track_layer_c(&mesh, &tr, &mt, cls, &deaths, &mut astar, &mut local);
		acc.merge_voter(&local, established);
	};

	// 12 Mages only -> MUST NOT ship C2 drop (mitigated class!).
	let mut acc_mage = LayerCAccum::default();
	for _ in 0..12 {
		run_drop(&mut acc_mage, CharClass::Mage, true, false);
	}
	let (_, ver_mage, _) = acc_mage.finalize(&mesh);
	assert_eq!(ver_mage.len(), 0, "Mage-only drops >14.57 yd must be rejected");

	// 10 non-mitigated established voters across 4 classes -> MUST ship C2 `crowd` drop!
	let mut acc_ok = LayerCAccum::default();
	let non_mit = [CharClass::Warrior, CharClass::Hunter, CharClass::Warlock, CharClass::Shaman];
	for i in 0..10 {
		run_drop(&mut acc_ok, non_mit[i % non_mit.len()], true, false);
	}
	let (veto_ok, ver_ok, _) = acc_ok.finalize(&mesh);
	assert_eq!(veto_ok.len(), 0);
	assert_eq!(ver_ok.len(), 1);
	assert_eq!(ver_ok[0].kind, "crowd");

	// Add EVEN ONE unestablished FATAL_FALL voter -> MUST HARD-VETO the drop (0 verified drops)!
	run_drop(&mut acc_ok, CharClass::Warrior, false, true);
	let (veto_fatal, ver_fatal, _) = acc_ok.finalize(&mesh);
	assert_eq!(ver_fatal.len(), 0, "even 1 fatal fall must hard-block C1/C2 drop!");
	assert!(!veto_fatal.is_empty(), "fatal rate > 1.5% must emit C0 vetoDrop");
}

#[test]
fn test_layer_d_level_60_ignores_low_level_hazard_disk() {
	let mut acc = LayerDAccum::default();
	// Create a hot cell in level band [21..25] (`band = 4`) with 20 passersby, 15 aggro, 4 elite deaths.
	let ck = HazardCellKey { bx: 10, by: 10, bz: 0, band: 4 };
	acc.cells.insert(
		ck,
		HazardCellAccum {
			n_pass: 20,
			aggro_w_sum: 15.0,
			aggro_voters: 15,
			death_w_sum: 12.0,
			death_voters: 4,
			elite_death_voters: 4,
			ui_map_id: 1431,
			sum_wx: 168.0 * 19.0,
			sum_wy: 168.0 * 19.0,
			sum_wz: 10.0 * 19.0,
			inc_cnt: 19,
			victim_lvls: vec![22; 19],
			killer_lvls: vec![26; 4],
		},
	);
	// Add benign baseline cells so zone baseline `r_z` is low (`~0.02`).
	for k in 0..20 {
		acc.cells.insert(HazardCellKey { bx: 100 + k, by: 100, bz: 0, band: 4 }, HazardCellAccum { n_pass: 50, aggro_w_sum: 1.0, aggro_voters: 1, ui_map_id: 1431, ..Default::default() });
	}

	let (disks, _) = acc.finalize();
	assert_eq!(disks.len(), 1);
	assert!(disks[0].elite);
	// Victim P80 = 22 (+5 = 27), Killer P80 = 26 (+6 = 32) -> maxLevel = min(27, 32) = 27!
	assert_eq!(disks[0].max_level, 27);
	assert!(point_hits_hazard(&disks, 168.0, 168.0, 10.0, 24).is_some(), "level 24 must see disk");
	assert!(point_hits_hazard(&disks, 168.0, 168.0, 10.0, 60).is_none(), "level 60 MUST ignore level-27 disk");
}

#[test]
fn test_layer_a_desire_and_layer_e_bimodal_priors() {
	assert_eq!(tier_from_voters(4), 0);
	assert_eq!(tier_from_voters(5), 1);
	assert_eq!(tier_from_voters(14), 1);
	assert_eq!(tier_from_voters(15), 2);
	assert_eq!(tier_from_voters(49), 2);
	assert_eq!(tier_from_voters(50), 3);

	// 2 stacked floors in same cell (`z = 0.0` and `z = 12.0`).
	let quads = vec![(0.0, 15.0, 0.0, 15.0, 0.0, false, 100), (0.0, 15.0, 0.0, 15.0, 12.0, true, 200)];
	let mesh = make_synthetic_mesh(&quads, &[]);

	let mut desire = DesireAccum::new(2);
	let mut layer_e = LayerEAccum::default();

	// 12 established voters on ground floor (z=0), 6 on upper indoor floor (z=12) -> bimodal!
	for v in 0..18 {
		let on_upper = v >= 12;
		let mut pset = FxHashSet::default();
		pset.insert(if on_upper { 1 } else { 0 });
		desire.merge_voter(&pset);

		let mut le = VoterLayerE::default();
		let tr = Track {
			c: 0,
			ticks: vec![make_tick(0.0, 5.0, 5.0, if on_upper { FLAG_INDOORS } else { 0 }, None)],
			npc_windows: Vec::new(),
			rest_times: Vec::new(),
			terminal_death: None,
			ended_by_teleport: false,
		};
		let mt = vec![MatchedTick { poly: Some(if on_upper { 1 } else { 0 }), z: if on_upper { 12.0 } else { 0.0 }, dist_xy: 0.0, stack_size: 2, gap_from_prev: false, fall_from_prev: false }];
		extract_track_layer_e(&mesh, &tr, &mt, &mut le);
		layer_e.merge_voter(&mut le, true);
	}

	let (des, seeds, _) = desire.finalize(&mesh);
	assert_eq!(seeds.len(), 2);
	assert_eq!(des.len(), 2); // 12 -> tier 1, 6 -> tier 1

	let (priors, _, st) = layer_e.finalize(&mesh);
	assert_eq!(st.bimodal_cells, 1);
	assert!(priors.iter().any(|p| p.wmo_area_id == 0 && !p.indoors && p.prob_pct == 67 && (p.z_primary - 0.0).abs() < 0.5), "general prior should pick ground floor at 67% (12/18)");
	assert!(priors.iter().any(|p| p.wmo_area_id == 0 && p.indoors && p.prob_pct == 100 && (p.z_primary - 12.0).abs() < 0.5), "indoors=true prior should pick upper floor at 100% (6/6)");
}

#[test]
fn test_privacy_firewall_and_deterministic_80_20_split() {
	// Verify 80/20 split is deterministic and near 20%.
	let mut hold = 0usize;
	for i in 0..1000 {
		let k = format!("voter-{i:04}");
		let h1 = is_holdout_key(&k);
		let h2 = is_holdout_key(&k);
		assert_eq!(h1, h2);
		if h1 {
			hold += 1;
		}
	}
	assert!((160..=240).contains(&hold), "expected ~20% holdout, got {hold}/1000");

	// Clean overlay must pass privacy scanner with 0 violations.
	let mut maps = std::collections::BTreeMap::new();
	maps.insert(
		"0".to_string(),
		MapOverlay {
			desire: vec![(10, 20, 3, 2)],
			stitches: Vec::new(),
			demotions: Vec::new(),
			veto_drops: Vec::new(),
			verified_drops: Vec::new(),
			hazards: Vec::new(),
			floor_priors: Vec::new(),
			walked_seeds: vec![(10, 20, 3)],
		},
	);
	let clean = serde_json::to_string(&TelemetryOverlayFile { magic: "PTEL".to_string(), version: 1, maps }).unwrap();
	assert!(scan_text_for_privacy("clean.json", &clean).is_empty());

	// Any leaked path, cohort, hex token, timestamp, or contributor key MUST fail!
	assert!(!scan_text_for_privacy("bad1", r#"{"path":"/home/user/file"}"#).is_empty());
	assert!(!scan_text_for_privacy("bad2", r#"{"id":"a1b2c3d4e5f60718"}"#).is_empty());
	assert!(!scan_text_for_privacy("bad3", r#"{"cohort":"x"}"#).is_empty());
	assert!(!scan_text_for_privacy("bad4", r#"{"ts":"2026-12-17"}"#).is_empty());
	assert!(!scan_text_for_privacy("bad5", r#"{"contributor":"local"}"#).is_empty());
	let _ = TILE_SIDE;
}
