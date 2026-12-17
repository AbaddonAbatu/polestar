//! Layer A — Crowd-Proven Corridors ("Desire Lines") & `walkedSeeds`.
//!
//! Counts distinct established voters per `(map, tx, ty, rawPolyIdx)` across dry-ground
//! Viterbi-matched corridors (including reconstructed shortest 3D polygon paths between
//! consecutive ticks so narrow doorways/slivers receive full support).
//!
//! Tier thresholds (Layer A):
//! - `< 5` established voters -> tier `0` (omitted)
//! - `5..=14` -> tier `1` (`-4%`)
//! - `15..=49` -> tier `2` (`-8%`)
//! - `>= 50` -> tier `3` (`-12%`)
//! - `walkedSeeds`: `>= 3` established voters (for `prune.rs`).

use rustc_hash::FxHashSet;

use crate::wrng::ContinentMesh;

pub const TIER1_MIN_VOTERS: u16 = 5;
pub const TIER2_MIN_VOTERS: u16 = 15;
pub const TIER3_MIN_VOTERS: u16 = 50;
pub const WALKED_SEED_MIN_VOTERS: u16 = 3;

#[inline]
pub fn tier_from_voters(v: u16) -> u8 {
	if v >= TIER3_MIN_VOTERS {
		3
	} else if v >= TIER2_MIN_VOTERS {
		2
	} else if v >= TIER1_MIN_VOTERS {
		1
	} else {
		0
	}
}

/// Per-continent dense distinct-voter counts (1 `u16` per kept ground polygon).
pub struct DesireAccum {
	pub counts: Vec<u16>,
}

impl DesireAccum {
	pub fn new(n_polys: usize) -> Self {
		Self { counts: vec![0u16; n_polys] }
	}

	/// Merge one established voter's deduplicated polygon set into the global counts.
	pub fn merge_voter(&mut self, polys: &FxHashSet<u32>) {
		for &p in polys {
			let slot = &mut self.counts[p as usize];
			*slot = slot.saturating_add(1);
		}
	}

	/// Export `(tx, ty, rawPolyIdx, tier)` for `tier >= 1` and `(tx, ty, rawPolyIdx)` for `walkedSeeds` (`>= 3`).
	pub fn finalize(&self, mesh: &ContinentMesh) -> (Vec<(i16, i16, u16, u8)>, Vec<(i16, i16, u16)>, DesireStats) {
		let mut desire = Vec::new();
		let mut seeds = Vec::new();
		let mut stats = DesireStats { total_polys: mesh.polys.len(), ..Default::default() };
		for (pi, &v) in self.counts.iter().enumerate() {
			if v >= WALKED_SEED_MIN_VOTERS {
				let p = &mesh.polys[pi];
				let tile = &mesh.tiles[p.tile_idx as usize];
				seeds.push((tile.tx, tile.ty, p.raw_poly_idx));
				stats.walked_seeds += 1;
				let tier = tier_from_voters(v);
				if tier >= 1 {
					desire.push((tile.tx, tile.ty, p.raw_poly_idx, tier));
					match tier {
						1 => stats.tier1 += 1,
						2 => stats.tier2 += 1,
						3 => stats.tier3 += 1,
						_ => {}
					}
				}
			}
		}
		desire.sort_unstable();
		seeds.sort_unstable();
		(desire, seeds, stats)
	}
}

#[derive(Default, Debug, Clone)]
pub struct DesireStats {
	pub total_polys: usize,
	pub walked_seeds: usize,
	pub tier1: usize,
	pub tier2: usize,
	pub tier3: usize,
}
