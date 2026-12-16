# Walking checks across the world

Use the detailed navigation grid to pick walks independently of the guides, then replay them with the addon. This can find a bad route before anyone asks for directions there. Keep the inputs and replay files local.

## Run a small check

Use the same grid as the release repack, the matching data build, Node, and LuaJIT or Lua 5.1. From the repository root, set `NAV_GRID` to the grid directory and `OUT` to an empty scratch directory outside the checkout.

```sh
E=tools/lib/nav/eval
node "$E/terrain-cases.js" --grid "$NAV_GRID" --tiles 0:31_40,1:29_31 > "$OUT/cases.json"
node "$E/world-replay.js" "$OUT/cases.json" --motion --grid "$NAV_GRID" > "$OUT/before.jsonl"
# After changing the route finder, use the same cases and movement settings.
node "$E/world-replay.js" "$OUT/cases.json" --motion --grid "$NAV_GRID" > "$OUT/after.jsonl"
node "$E/world-report.js" "$OUT/cases.json" "$OUT/after.jsonl" --before "$OUT/before.jsonl"
```

The report matches each walk by case, faction, direction and height mode. It rejects missing and duplicate results, unexpected ids, mixed movement modes and changes to the query. A gain on one walk cannot hide a loss on another. Keep the flagged ids and check the actual turns on both versions.

## Run a wider check

Omit `--tiles` to consider every indexed tile. The default sample uses `--seed 1 --per-tile 3`. Change the seed for a second sample. The inventory includes each skipped tile and the reason it had no test. A case has a sequence of reciprocal, dry links that joins its endpoints. This establishes one possible walk on this grid. Another path may be shorter, safer or cheaper.

By default the replay requests both directions for both factions. Use `--faction Alliance` or `--faction Horde` to restrict the run. Use `--blind` for a second run with the player's height withheld from the addon. The simulated player stays on the physical surface and the destination keeps its height. Pass the same options to the report. Keep these runs in separate reports.

To split a large run, use `--parts N --index I` with indices from zero through N minus one. Give the report all result files as positional arguments. Use one `--before FILE` for each earlier file. The report expects the complete inventory. For a quick look at a few rows use `--limit` on the replay alone.

## Check the joins between tiles

The regular sample stays inside a tile. To exercise shared edges, make a
second set of cases. Run the same replay and report commands on that file.

```sh
node "$E/seam-cases.js" --grid "$NAV_GRID" --seed 1 --per-edge 2 > "$OUT/seams.json"
node "$E/world-replay.js" "$OUT/seams.json" --motion --grid "$NAV_GRID" > "$OUT/seams.jsonl"
node "$E/world-report.js" "$OUT/seams.json" "$OUT/seams.jsonl"
```

Each case has a dry path across one shared edge, with a link back along
every step. The addon chooses its own path. To repeat a few edges, pass
`--edges 0:26_34:E,1:24_41:S` to the generator. Each id names a continent,
tile and its east or south edge. The inventory lists the reason for every
edge without a sample. A gap can mean that the search ran out of suitable
starts even though the edge has walking links.

## Read the results

- The route state describes a single walking search. A checked path can still leave the player stuck during movement. The travel planner can also pick a different route.
- With `--motion`, the simulator follows the addon's guidance at 7 yards per second with five movement samples per second. Adjust `--speed`, `--hz`, `--seconds` or `--level` for a separate experiment. Without `--grid`, it estimates height using the walking map itself.
- With `--motion --grid DIR`, each move follows the linked surface across the detailed cells in order. A move without a link stops the test. Jumps, climbs, swimming and other special moves need separate checks. A lift or other transport ends the walking leg. A missing zone or an excursion outside the loaded sample is a coverage gap.
- `reached` means the simulated position came within five yards in three dimensions. `radius` records an earlier arrival reported by the addon. `height mismatch` marks an arrival over five yards above or below the target, which can also happen on a slope. `lastEight` counts stops without guidance within eight horizontal yards, after allowing three seconds for a new walk.
- A turn over 150 degrees is counted once per change of direction. `nearBorder` counts these turns in the ten seconds following a zone change. Inspect normal switchbacks separately from repeated reversals.
- The report flags checked dry walks longer than 1.5 times the sample walk plus 20 yards. Check faction restrictions, hazards, slope and endpoint floors before deciding a detour is avoidable.
- Use `--segments FILE` on a replay to write a separate tab-separated list of walking segments and movement steps. It omits rides, stationary samples and segments without both heights. The columns are an id, continent and two world positions in north, west and height order. The file must be new.
- Feed those segments to the [terrain checker](../../tools/nav/clearance/README.md) to find the first blocked step on each line. Use `--literal` to include the endpoint cells of a movement step. For a turn, supply its two adjacent legs together with `--pairs` so the checker also tests the crossing at their shared point. Offset samples test nearby lines and can miss obstacles between samples.

These are offline checks. The grid records surface heights at cell resolution. It can miss small obstacles, and a crossing exactly on an edge can change with a small movement. Keep in-game reports and independent checks of doors, floors and moving lifts alongside these results.
