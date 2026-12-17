//! Stage 2 — Slide-cliff elimination (`area == 11`) and playable-component pruning.
//!
//! Drops `BEREICH_RUTSCH` (`area == 11`), builds the 3D ground connectivity graph across internal
//! shared half-edges, cross-tile portals, lifts, and curated overrides, and retains only playable
//! components seeded by Polestar's game data (`travel.json`, `spawnz.json`, `npcs.json`,
//! `objects.json`, `crossings.json`, `places.json`, optional telemetry `walkedSeeds`) plus
//! `>= 200`-polygon components in `V4` mode.

use crate::cost::{tile_key, world_to_tile, wrng_area};
use crate::telemetry::MapTelemetry;
use crate::wrng::{RawTile, WrngContinent};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::Value;
use std::path::Path;

/// Pruning tier policy for unreachable islands and cliff slides.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PruneTier {
	/// Keep seeded components plus all unseeded components with `>= 200` polygons (default).
	V4,
	/// Keep strictly seeded components only.
	V5,
}

impl PruneTier {
	pub fn parse(s: Option<&str>) -> Result<Self, String> {
		match s {
			None | Some("v4") | Some("V4") => Ok(PruneTier::V4),
			Some("v5") | Some("V5") => Ok(PruneTier::V5),
			Some(other) => Err(format!("prune: unknown --tier {other:?} (expected v4 or v5)")),
		}
	}
}

/// Reachability seed gathered from Polestar's clean data files.
#[derive(Clone, Copy, Debug)]
pub enum PruneSeed {
	/// Known 3D position (flight masters, inns, lifts, crossings, 3D spawns, overrides).
	Point3D { wx: f64, wy: f64, wz: f64 },
	/// 2D map-percent position (NPC/object/place spawns without Z — seeds overlapping vertical floors).
	Point2D { wx: f64, wy: f64 },
	/// Direct raw WRNG polygon seed from aggregate walked telemetry.
	RawPoly { tx: i16, ty: i16, raw_idx: u16 },
}

/// Bridge endpoints (lifts and curated overrides) that connect separate 3D components during pruning.
#[derive(Clone, Copy, Debug)]
pub struct PruneBridge {
	pub a: [f64; 3],
	pub b: [f64; 3],
}

#[derive(Clone, Copy, Debug, Default)]
pub struct PruneStats {
	pub input_polys: usize,
	pub dropped_rutsch: usize,
	pub dropped_unseeded: usize,
	pub kept_polys: usize,
	pub kept_tiles: usize,
	pub total_components: usize,
	pub seeded_components: usize,
	pub kept_components: usize,
	pub seeds_matched: usize,
	pub bridges_linked: usize,
}

struct UnionFind {
	parent: Vec<u32>,
	size: Vec<u32>,
}

impl UnionFind {
	fn new(n: usize) -> Self {
		Self { parent: (0..n as u32).collect(), size: vec![1; n] }
	}

	fn find(&mut self, mut x: u32) -> u32 {
		while self.parent[x as usize] != x {
			let p = self.parent[x as usize];
			self.parent[x as usize] = self.parent[p as usize];
			x = p;
		}
		x
	}

	fn union(&mut self, a: u32, b: u32) {
		let mut ra = self.find(a);
		let mut rb = self.find(b);
		if ra == rb {
			return;
		}
		if self.size[ra as usize] < self.size[rb as usize] {
			std::mem::swap(&mut ra, &mut rb);
		}
		self.parent[rb as usize] = ra;
		self.size[ra as usize] += self.size[rb as usize];
	}
}

/// Point-in-convex-polygon test in WoW `(wx, wy)` using CCW winding (allows small boundary slack).
pub fn point_in_poly_2d(tile: &RawTile, orig_wx: f64, orig_wy: f64, pi: usize, wx: f64, wy: f64) -> bool {
	let p = &tile.polys[pi];
	let n = p.verts.len();
	let mut inside = false;
	let mut j = n - 1;
	for i in 0..n {
		let vi = tile.vert_world(orig_wx, orig_wy, p.verts[i]);
		let vj = tile.vert_world(orig_wx, orig_wy, p.verts[j]);
		if ((vi[1] > wy) != (vj[1] > wy)) && (wx < (vj[0] - vi[0]) * (wy - vi[1]) / (vj[1] - vi[1]) + vi[0]) {
			inside = !inside;
		}
		j = i;
	}
	inside
}

fn read_json_opt(path: &Path) -> Option<Value> {
	std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

fn map_pct_to_world(frames: &Value, ui_map: &str, frame_kind: &str, x: f64, y: f64) -> Option<(u32, f64, f64)> {
	let prefer_era = frame_kind == "e" || frame_kind == "era";
	let fr = if prefer_era { frames["era"].get(ui_map).or_else(|| frames["forever"].get(ui_map)) } else { frames["forever"].get(ui_map).or_else(|| frames["era"].get(ui_map)) }?;
	let c = fr["c"].as_u64()? as u32;
	let left = fr["left"].as_f64()?;
	let right = fr["right"].as_f64()?;
	let top = fr["top"].as_f64()?;
	let bottom = fr["bottom"].as_f64()?;
	let wx = top + (y / 100.0) * (bottom - top);
	let wy = left + (x / 100.0) * (right - left);
	Some((c, wx, wy))
}

/// Collect all clean Polestar reachability seeds for `map_id`.
pub fn collect_seeds(root: &Path, map_id: u32, bridges: &[PruneBridge], telemetry: Option<&MapTelemetry>) -> Result<Vec<PruneSeed>, String> {
	let mut seeds = Vec::new();

	// 1. Fixed places from forge-nav (flight masters, inns, boats, zeppelins, trams, lifts, portals, crossings).
	if let Ok(places) = forge_nav::pack::reach::fixed_places(root) {
		for p in places {
			if p.map == map_id {
				seeds.push(PruneSeed::Point3D { wx: p.x, wy: p.y, wz: p.z });
			}
		}
	}

	// 2. Lift and override bridge endpoints themselves.
	for b in bridges {
		seeds.push(PruneSeed::Point3D { wx: b.a[0], wy: b.a[1], wz: b.a[2] });
		seeds.push(PruneSeed::Point3D { wx: b.b[0], wy: b.b[1], wz: b.b[2] });
	}

	let forever = root.join("data/forever");
	// 3. 3D NPC and object spawns from spawnz.json.
	if let Some(spawnz) = read_json_opt(&forever.join("spawnz.json")) {
		for section in ["npc", "object"] {
			for list in spawnz[section].as_object().into_iter().flat_map(|o| o.values()) {
				for s in list.as_array().into_iter().flatten() {
					if let (Some(sc), Some(wx), Some(wy), Some(wz)) = (s[0].as_u64(), s[1].as_f64(), s[2].as_f64(), s[3].as_f64()) {
						if sc as u32 == map_id {
							seeds.push(PruneSeed::Point3D { wx, wy, wz });
						}
					}
				}
			}
		}
	}

	// 4. 2D spawns from npcs.json, objects.json, and data/places.json via map-frames.json.
	if let Some(frames) = read_json_opt(&forever.join("map-frames.json")) {
		for file in ["npcs.json", "objects.json"] {
			if let Some(doc) = read_json_opt(&forever.join(file)) {
				for entry in doc.as_object().into_iter().flat_map(|o| o.values()) {
					for (ui_map, sp) in entry["spawns"].as_object().into_iter().flatten() {
						let fk = sp["f"].as_str().unwrap_or("e");
						for pt in sp["pts"].as_array().into_iter().flatten() {
							if let (Some(x), Some(y)) = (pt[0].as_f64(), pt[1].as_f64()) {
								if let Some((c, wx, wy)) = map_pct_to_world(&frames, ui_map, fk, x, y) {
									if c == map_id {
										seeds.push(PruneSeed::Point2D { wx, wy });
									}
								}
							}
						}
					}
				}
			}
		}

		if let Some(places_doc) = read_json_opt(&root.join("data/places.json")) {
			for rec in places_doc["places"].as_array().into_iter().flatten() {
				if let Some(at) = rec.get("at").and_then(Value::as_object) {
					if let (Some(m), Some(x), Some(y)) = (at.get("map").and_then(Value::as_u64), at.get("x").and_then(Value::as_f64), at.get("y").and_then(Value::as_f64)) {
						let fk = at.get("frame").and_then(Value::as_str).unwrap_or("e");
						if let Some((c, wx, wy)) = map_pct_to_world(&frames, &m.to_string(), fk, x, y) {
							if c == map_id {
								seeds.push(PruneSeed::Point2D { wx, wy });
							}
						}
					}
				}
				if let Some(path) = rec.get("path").and_then(Value::as_object) {
					if let Some(m) = path.get("map").and_then(Value::as_u64) {
						let fk = path.get("frame").and_then(Value::as_str).unwrap_or("e");
						for pt in path.get("points").and_then(Value::as_array).into_iter().flatten() {
							if let (Some(x), Some(y)) = (pt[0].as_f64(), pt[1].as_f64()) {
								if let Some((c, wx, wy)) = map_pct_to_world(&frames, &m.to_string(), fk, x, y) {
									if c == map_id {
										seeds.push(PruneSeed::Point2D { wx, wy });
									}
								}
							}
						}
					}
				}
			}
		}
	}

	// 5. Optional aggregate walked polygon seeds from telemetry.
	if let Some(tel) = telemetry {
		for ws in &tel.walked_seeds {
			let (tx, ty, raw_idx) = ws.parts();
			seeds.push(PruneSeed::RawPoly { tx, ty, raw_idx });
		}
	}

	Ok(seeds)
}

/// Snap a 3D point `(wx, wy, wz)` to the nearest surviving pre-prune polygon global index within `max_r` XY.
fn snap_3d_global(mesh: &WrngContinent, poly_gid: &[Vec<u32>], wx: f64, wy: f64, wz: f64, max_r: f64, max_dz: f64) -> Option<u32> {
	let (tx0, ty0) = world_to_tile(mesh.orig_wx, mesh.orig_wy, wx - max_r, wy - max_r);
	let (tx1, ty1) = world_to_tile(mesh.orig_wx, mesh.orig_wy, wx + max_r, wy + max_r);
	let mut best: Option<(f64, u32)> = None;
	for tx in tx0..=tx1 {
		for ty in ty0..=ty1 {
			let Some(&ti) = mesh.by_key.get(&tile_key(tx, ty)) else { continue };
			let t = &mesh.tiles[ti];
			let gids = &poly_gid[ti];
			for (pi, &gid) in gids.iter().enumerate() {
				if gid == u32::MAX {
					continue;
				}
				let c = t.poly_centroid(mesh.orig_wx, mesh.orig_wy, pi);
				let dxy = ((c[0] - wx).powi(2) + (c[1] - wy).powi(2)).sqrt();
				if dxy > max_r + 25.0 {
					continue;
				}
				let inside = point_in_poly_2d(t, mesh.orig_wx, mesh.orig_wy, pi, wx, wy);
				if !inside && dxy > max_r {
					continue;
				}
				let dz = (c[2] - wz).abs();
				if dz > max_dz {
					continue;
				}
				let score = (if inside { 0.0 } else { dxy }) + dz * 2.5;
				if best.is_none_or(|b| score < b.0) {
					best = Some((score, gid));
				}
			}
		}
	}
	best.map(|b| b.1)
}

/// Drop `area == 11` (`BEREICH_RUTSCH`) and prune unreachable/unseeded components in-place.
pub fn prune_continent(mesh: &mut WrngContinent, seeds: &[PruneSeed], bridges: &[PruneBridge], tier: PruneTier) -> PruneStats {
	let mut stats = PruneStats::default();

	// Assign contiguous global IDs to all non-RUTSCH ground polygons, and build raw_idx lookup per tile.
	let mut poly_gid: Vec<Vec<u32>> = Vec::with_capacity(mesh.tiles.len());
	let mut raw_to_gid: Vec<FxHashMap<u16, u32>> = Vec::with_capacity(mesh.tiles.len());
	let mut total_alive = 0u32;

	for t in &mesh.tiles {
		let mut gids = vec![u32::MAX; t.polys.len()];
		let mut rmap = FxHashMap::default();
		for (pi, p) in t.polys.iter().enumerate() {
			stats.input_polys += 1;
			if p.area == wrng_area::RUTSCH {
				stats.dropped_rutsch += 1;
				continue;
			}
			gids[pi] = total_alive;
			rmap.insert(p.raw_idx, total_alive);
			total_alive += 1;
		}
		poly_gid.push(gids);
		raw_to_gid.push(rmap);
	}

	let mut uf = UnionFind::new(total_alive as usize);

	// 1. Internal shared half-edge connectivity per tile.
	let mut edge_map: FxHashMap<(u16, u16), u32> = FxHashMap::default();
	for (ti, t) in mesh.tiles.iter().enumerate() {
		edge_map.clear();
		let gids = &poly_gid[ti];
		for (pi, p) in t.polys.iter().enumerate() {
			let gid = gids[pi];
			if gid == u32::MAX {
				continue;
			}
			let n = p.verts.len();
			for e in 0..n {
				let va = p.verts[e];
				let vb = p.verts[(e + 1) % n];
				if let Some(&nbr) = edge_map.get(&(vb, va)) {
					uf.union(gid, nbr);
				} else {
					edge_map.insert((va, vb), gid);
				}
			}
		}
	}

	// 2. Cross-tile ground links read from WRNG.
	for (ti, t) in mesh.tiles.iter().enumerate() {
		let gids = &poly_gid[ti];
		for (pi, p) in t.polys.iter().enumerate() {
			let gid = gids[pi];
			if gid == u32::MAX {
				continue;
			}
			for el in &p.ext_links {
				if let Some(&dti) = mesh.by_key.get(&el.dst_tile_key) {
					if let Some(&dgid) = raw_to_gid[dti].get(&el.dst_raw_poly) {
						uf.union(gid, dgid);
					}
				}
			}
		}
	}

	// 3. Bridge components joined by lifts and curated overrides.
	for b in bridges {
		let ga = snap_3d_global(mesh, &poly_gid, b.a[0], b.a[1], b.a[2], 12.0, 8.0).or_else(|| snap_3d_global(mesh, &poly_gid, b.a[0], b.a[1], b.a[2], 25.0, 15.0));
		let gb = snap_3d_global(mesh, &poly_gid, b.b[0], b.b[1], b.b[2], 12.0, 8.0).or_else(|| snap_3d_global(mesh, &poly_gid, b.b[0], b.b[1], b.b[2], 25.0, 15.0));
		if let (Some(a), Some(b)) = (ga, gb) {
			uf.union(a, b);
			stats.bridges_linked += 1;
		}
	}

	// 4. Mark seeded components in two passes so 2D heightless NPC/object spawns never seed unreachable
	// decorative roofs stacked directly above an already-playable floor component.
	let mut seeded_roots: FxHashSet<u32> = FxHashSet::default();
	// Pass 1: 3D exact seeds (RawPoly telemetry, fixed places, lifts/overrides, spawnz.json).
	for seed in seeds {
		match *seed {
			PruneSeed::RawPoly { tx, ty, raw_idx } => {
				if let Some(&ti) = mesh.by_key.get(&tile_key(tx as i32, ty as i32)) {
					if let Some(&gid) = raw_to_gid[ti].get(&raw_idx) {
						seeded_roots.insert(uf.find(gid));
						stats.seeds_matched += 1;
					}
				}
			}
			PruneSeed::Point3D { wx, wy, wz } => {
				if let Some(gid) = snap_3d_global(mesh, &poly_gid, wx, wy, wz, 12.0, 8.0).or_else(|| snap_3d_global(mesh, &poly_gid, wx, wy, wz, 20.0, 16.0)) {
					seeded_roots.insert(uf.find(gid));
					stats.seeds_matched += 1;
				}
			}
			PruneSeed::Point2D { .. } => {}
		}
	}
	// Pass 2: 2D heightless seeds — if any stacked polygon at (wx, wy) is already in a seeded component,
	// that spawn is already served without seeding disconnected roofs above it; otherwise seed the
	// largest connected component at (wx, wy) (tie-breaking lowest Z).
	for seed in seeds {
		let PruneSeed::Point2D { wx, wy } = *seed else { continue };
		let (tx, ty) = world_to_tile(mesh.orig_wx, mesh.orig_wy, wx, wy);
		let mut hit = false;
		if let Some(&ti) = mesh.by_key.get(&tile_key(tx, ty)) {
			let t = &mesh.tiles[ti];
			let gids = &poly_gid[ti];
			let mut already_seeded = false;
			let mut best_unseeded: Option<(u32, f64, u32)> = None; // (comp_size, centroid_z, root)
			for (pi, &gid) in gids.iter().enumerate() {
				if gid != u32::MAX && point_in_poly_2d(t, mesh.orig_wx, mesh.orig_wy, pi, wx, wy) {
					hit = true;
					let r = uf.find(gid);
					if seeded_roots.contains(&r) {
						already_seeded = true;
					} else {
						let sz = uf.size[r as usize];
						let cz = t.poly_centroid(mesh.orig_wx, mesh.orig_wy, pi)[2];
						if best_unseeded.is_none_or(|b| sz > b.0 || (sz == b.0 && cz < b.1)) {
							best_unseeded = Some((sz, cz, r));
						}
					}
				}
			}
			if !already_seeded {
				if let Some((_, _, r)) = best_unseeded {
					seeded_roots.insert(r);
				}
			}
		}
		if !hit {
			// Small fallback radius for spawns slightly outside a polygon edge.
			if let Some(gid) = snap_3d_global(mesh, &poly_gid, wx, wy, 0.0, 10.0, 1e9) {
				seeded_roots.insert(uf.find(gid));
				hit = true;
			}
		}
		if hit {
			stats.seeds_matched += 1;
		}
	}

	// Count components and decide keep mask per root.
	let mut all_roots: FxHashSet<u32> = FxHashSet::default();
	let mut kept_roots: FxHashSet<u32> = FxHashSet::default();
	for gid in 0..total_alive {
		let r = uf.find(gid);
		if all_roots.insert(r) {
			let keep = seeded_roots.contains(&r) || (tier == PruneTier::V4 && uf.size[r as usize] >= 200);
			if keep {
				kept_roots.insert(r);
			}
		}
	}
	stats.total_components = all_roots.len();
	stats.seeded_components = seeded_roots.len();
	stats.kept_components = kept_roots.len();

	// 5. Filter tiles and polygons in-place, compacting vertices.
	let mut new_tiles = Vec::with_capacity(mesh.tiles.len());
	let mut new_by_key = FxHashMap::default();

	for (ti, mut tile) in std::mem::take(&mut mesh.tiles).into_iter().enumerate() {
		let gids = &poly_gid[ti];
		let mut kept_polys = Vec::with_capacity(tile.polys.len());
		for (pi, poly) in tile.polys.into_iter().enumerate() {
			let gid = gids[pi];
			if gid == u32::MAX {
				continue;
			}
			let r = uf.find(gid);
			if kept_roots.contains(&r) {
				kept_polys.push(poly);
			} else {
				stats.dropped_unseeded += 1;
			}
		}
		if kept_polys.is_empty() {
			continue;
		}
		tile.polys = kept_polys;
		tile.compact_verts();
		stats.kept_polys += tile.polys.len();
		new_by_key.insert(tile.key(), new_tiles.len());
		new_tiles.push(tile);
	}

	stats.kept_tiles = new_tiles.len();
	mesh.tiles = new_tiles;
	mesh.by_key = new_by_key;
	stats
}
