'use strict';
// Band S (shared-zones) regression tests for Shen'dralas and Mount Hyjal.
//
// Needs data/forever (forge data build); skips without it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { needs } = require('./helpers/data');
const { compileSources } = require('../tools/lib/dsl/project');
const { loadData } = require('../tools/lib/dsl/data');
const { Geo } = require('../tools/lib/planner/geo');
const { DATA, ROOT } = require('../tools/lib/paths');

const skip = needs('quests.json', 'npcs.json', 'objects.json', 'items.json', 'map-frames.json');

let dataCache;
const refData = () => (dataCache ||= loadData(DATA));
const compiledCache = new Map();
function compiled(rel) {
	if (!compiledCache.has(rel)) {
		const file = path.join(ROOT, 'guides', rel);
		const { guides } = compileSources([{ file, text: fs.readFileSync(file, 'utf8') }], refData());
		assert.equal(guides.length, 1, `${rel} compiles`);
		compiledCache.set(rel, guides[0]);
	}
	return compiledCache.get(rel);
}
const goalsOf = (rel) => compiled(rel).steps.flatMap((step, i) => step.goals.map((goal) => ({ s: i + 1, step, goal })));
const is = (t, quest) => (g) => g.t === t && g.quest === quest;
const idxOf = (list, label, pred) => {
	const i = list.findIndex(({ goal }) => pred(goal));
	assert.ok(i >= 0, `${label} is in the guide`);
	return i;
};

test('Band S: Shen\'dralas keeps Partially Digested Collar (93568) optional and preserves Horde Camp Mojache hearth', { skip }, () => {
	const list = goalsOf('forever/40-50/shendralas.guide');
	const collar = idxOf(list, 'collect 259461', (g) => g.t === 'collect' && g.item === 259461 && g.npc === 255207);
	const acc = idxOf(list, 'accept 93568', is('accept', 93568));
	const ti = idxOf(list, 'turnin 93568', is('turnin', 93568));
	assert.ok(list[collar].goal.optional, 'Prowler collar collect is optional');
	assert.ok(!list[acc].goal.optional && !list[ti].goal.optional, 'Liranne accept and turnin are required once the collar drops');
	assert.ok((list[acc].step.when || []).some((p) => p.k === 'has' && !p.neg && p.item === 259461), 'Liranne gated on carrying item 259461');
	assert.ok((list[acc].step.when || []).some((p) => p.k === 'turnedin' && !p.neg && [].concat(p.q).includes(93016)), 'Liranne waits for 93016');
	assert.ok(!list.some(({ goal }) => goal.t === 'sethome' || goal.t === 'hearth'), 'no sethome or hearth clobbering Horde Camp Mojache bind');
});

test('Band S: Mount Hyjal consolidates Felblood Scar before the level-58 warlocks and Ashen workstations', { skip }, () => {
	const list = goalsOf('forever/50-60/mount-hyjal.guide');
	const tOoze = idxOf(list, 'turnin 95380', is('turnin', 95380));
	const tPine = idxOf(list, 'turnin 96262', is('turnin', 96262));
	const aExp = idxOf(list, 'accept 95316', is('accept', 95316));
	const tDying = idxOf(list, 'turnin 96321', is('turnin', 96321));
	const warlocks = idxOf(list, 'kill 95379.1', (g) => g.t === 'kill' && g.quest === 95379);
	const firstStation = idxOf(list, 'use 273323', (g) => g.t === 'use' && g.item === 273323);
	const stations = idxOf(list, 'complete 95316', is('complete', 95316));
	assert.ok(tOoze < warlocks && tPine < warlocks && aExp < warlocks && tDying < warlocks, 'pinecones, slime ooze, and Velician turn in before the warlocks');
	assert.ok(firstStation > warlocks && list[firstStation].s === list[warlocks].s + 1 && list[stations].s === list[warlocks].s + 4, 'Ashen workstations run right after the warlocks in the same camp pass');
});

test('Band S: Mount Hyjal runs Malorne\'s Retreat (92064) on the second Barkskin Burrow pass with cliff-fall warnings', { skip }, () => {
	const list = goalsOf('forever/50-60/mount-hyjal.guide');
	const tBarkskin = idxOf(list, 'turnin 93826', is('turnin', 93826));
	const aBranch = idxOf(list, 'accept 92702', is('accept', 92702));
	const kBranch = idxOf(list, 'kill 92064.1', (g) => g.t === 'kill' && g.quest === 92064);
	const tPack = idxOf(list, 'turnin 93383', is('turnin', 93383));
	assert.ok(tBarkskin < aBranch && aBranch < kBranch && kBranch < tPack, 'Malorne\'s Retreat runs right after the second Barkskin Burrow hand-ins');
	assert.match(list[kBranch].step.note || '', /cliff drop/i, 'Tree Free warns about the cliff drop north of Fenwick');
	assert.match(list[tPack].step.note || '', /ride around down the slope rather than jumping off/i, 'survival pack warns not to jump off the ledge');
});

test('Band S: Mount Hyjal Mourning\'s Rest shows hunting grounds with warnings and keeps event pins clear of patrols', { skip }, () => {
	const npcs = JSON.parse(fs.readFileSync(path.join(DATA, 'npcs.json'), 'utf8'));
	const geo = new Geo(
		JSON.parse(fs.readFileSync(path.join(DATA, 'map-frames.json'), 'utf8')),
		JSON.parse(fs.readFileSync(path.join(DATA, 'zones.json'), 'utf8')),
	);
	const toW = (x, y) => geo.toWorld(2482, x, y, 'l');
	const dist = (a, b) => Math.hypot(a.wx - b.wx, a.wy - b.wy);
	const spawnsOf = (id) => (npcs[id]?.spawns?.['2482']?.pts || []).map(([x, y]) => toW(x, y));
	const wailers = spawnsOf(249226);
	const wyrms = spawnsOf(255691);
	const doomguards = spawnsOf(249236);

	const list = goalsOf('forever/50-60/mount-hyjal.guide');
	for (const [label, pred] of [
		['92449.2', (g) => g.t === 'kill' && g.quest === 92449 && g.oi === 2],
		['95026.2', (g) => g.t === 'kill' && g.quest === 95026 && g.oi === 2],
		['96957.1', (g) => g.t === 'collect' && g.quest === 96957 && g.oi === 1],
		['92317.1', (g) => g.t === 'collect' && g.quest === 92317 && g.oi === 1],
		['92591.1', (g) => g.t === 'collect' && g.quest === 92591 && g.oi === 1],
		['92592.1', (g) => g.t === 'collect' && g.quest === 92592 && g.oi === 1],
	]) {
		const { goal, step } = list[idxOf(list, label, pred)];
		if ([92449, 95026, 96957, 92317].includes(goal.quest)) {
			assert.match(step.note, /Careful:.*Death Wailers/);
			assert.match(step.note, /Spectral Frostwyrms/);
			if (!needs('mechanics.json', 'professions.json')) {
				assert.ok(goal.spots.length > 1 && goal.spots.every((spot) => spot.n > 0), label + ' has real spawn regions');
			}
			continue;
		}
		const pts = [{ x: goal.x, y: goal.y }, ...(goal.spots || []).filter((s) => !s.alt)];
		for (const p of pts) {
			const w = toW(p.x, p.y);
			const minDW = Math.min(...wailers.map((t) => dist(w, t)));
			const minSF = Math.min(...wyrms.map((t) => dist(w, t)));
			assert.ok(minDW > 40, `${label} spot (${p.x},${p.y}) >40 yd from Death Wailers (${minDW.toFixed(1)} yd)`);
			assert.ok(minSF > 40, `${label} spot (${p.x},${p.y}) >40 yd from Spectral Frostwyrms (${minSF.toFixed(1)} yd)`);
		}
	}

	const { goal: bv } = list[idxOf(list, 'use 97010.1', (g) => g.t === 'use' && g.quest === 97010)];
	const minDG = Math.min(...doomguards.map((t) => dist(toW(bv.x, bv.y), t)));
	assert.ok(minDG > 40, `Blind Vengeance (${bv.x},${bv.y}) >40 yd from Doomguards (${minDG.toFixed(1)} yd)`);
});

// The public quest data has only part of the spawn list. Check the actual
// shipped areas there too, including the individual bone locations.
test('Shared guides ship all 198 Protectors, both Ravener hunts, Stolen Life and 14 bone locations', () => {
	const { ADDONS, runAddon } = require('./helpers/lua');
	const { emitted } = runAddon({ script: `
		local function register(guide)
			if guide.id ~= "forever/50-60/mount-hyjal" and guide.id ~= "forever/40-50/shendralas" then return end
			local steps = guide.steps or setfenv(assert(loadstring(guide.stepsSrc)), {})()
			for _, step in ipairs(steps) do
				for _, goal in ipairs(step.goals) do
					if goal.quest and goal.oi and goal.spotsPacked then emit({goal.quest, goal.oi, goal.spotsPacked}) end
				end
			end
		end
		local env = { Polestar = { RegisterGuide = register, RetireGuides = function() end } }
		setfenv(assert(loadfile(${JSON.stringify(ADDONS)} .. "/Polestar_Guides/Guides.lua")), env)()
	` });
	for (const [quest, oi] of [[99257, 1], [92449, 2], [95026, 2], [92317, 1], [96957, 1]]) {
		const rows = emitted.filter(([q, i]) => q === quest && i === oi);
		assert.equal(rows.length, 1, String(quest));
		const spots = rows[0][2].split(';').map((spot) => spot.split(',').map(Number));
		if (quest === 99257) {
			// Regions overlap. Count each spawn once by checking its position.
			assert.ok(spots.every(([, , , , count]) => count > 0));
			assert.ok(spots.reduce((sum, spot) => sum + spot[4], 0) >= 198);
			if (!needs('mechanics.json', 'professions.json')) {
				const geo = new Geo(refData().mapFrames, refData().zones);
				const world = (x, y) => geo.toWorld(2652, x, y, 'l');
				const areas = spots.map(([x, y, , r]) => ({ ...world(x, y), r }));
				const row = refData().spawns('npc', 252711).find((s) => s.map === 2652);
				for (const [x, y] of [...row.pts, ...row.more]) {
					const p = world(x, y);
					assert.ok(areas.some((a) => Math.hypot(p.wx - a.wx, p.wy - a.wy) <= a.r + 0.01), 'Protector at ' + [x, y]);
				}
			}
		} else if (quest === 96957) {
			assert.equal(new Set(spots.map(([x, y]) => x + ',' + y)).size, 14);
			assert.ok(spots.every(([, , , radius]) => radius === 0));
		} else {
			assert.ok(spots.length > 1 && spots.every(([, , , , count]) => count > 0), String(quest));
		}
	}
});
