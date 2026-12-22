'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { needs } = require('./helpers/data');
const { goals, refData } = require('./helpers/guides-reported');
const { worldPoint } = require('../tools/lib/dsl/heights');

const skip = needs('professions.json', 'mechanics.json', 'npcs.json');
const route = (id) => goals('forever/' + id + '.guide');

test('Burning Steppes shows all War Reavers and Black Broodlings without a two-stop route (#7043, #7041)', { skip }, () => {
	const data = refData();
	const list = route('horde/50-60/04-azshara');
	for (const [item, npc, count, danger] of [[11266, 7039, 20, 'Thauris Balgarr'], [12283, 7047, 14, 'Volchan']]) {
		const { step, goal } = list.find(({ goal }) => goal.t === 'collect' && goal.item === item);
		assert.equal(goal.map, 1428);
		assert.equal(goal.npc, npc);
		assert.ok(goal.spots.every((s) => s.n > 0), 'each region comes from spawns');
		assert.match(step.note, new RegExp('Careful:[^"]*' + danger));
		const row = data.spawns('npc', npc).find((s) => s.map === goal.map);
		const points = [...row.pts, ...row.more];
		assert.equal(points.length, count);
		const discs = goal.spots.map((s) => ({ ...worldPoint(data, { ...goal, ...s }), r: s.r }));
		for (const [x, y] of points) {
			const p = worldPoint(data, { map: goal.map, f: row.f, x, y });
			assert.ok(discs.some((d) => Math.hypot(p.wx - d.wx, p.wy - d.wy) <= d.r + 0.01), npc + ' at ' + [x, y]);
		}
	}
});

test('both Horde visits to Zul\'Mamwe target common Skullsplitters for both drops (#7089)', { skip }, () => {
	for (const guide of ['01-stranglethorn-vale', '02-feralas']) {
		const list = route('horde/40-50/' + guide);
		for (const item of [1524, 3916]) {
			const { goal } = list.find(({ goal }) => goal.t === 'collect' && goal.item === item);
			assert.equal(goal.map, 1434);
			// The level 44 Spiritchasers are four levels above the first route's
			// ceiling. Both drops should include them only on the return visit.
			for (const npc of [667, 669, 670, 672, 696, 780, 781, 782, 783, 784]) {
				const expected = npc !== 672 || guide === '02-feralas';
				assert.equal(goal.fromNpcs.some((n) => n.npc === npc), expected, guide + ' ' + item + ' from ' + npc);
			}
		}
	}
});

test('Commission pickups are alternatives and optional Scourgestones never require equipping it (#7083)', { skip }, () => {
	const horde = route('horde/50-60/05-eastern-plaguelands');
	for (const [quest, npc] of [[5405, 10839], [5503, 11039]]) {
		const { step, goal } = horde.find(({ goal }) => goal.t === 'turnin' && goal.quest === quest);
		assert.equal(goal.npc, npc);
		assert.ok(goal.direct);
		for (const q of [5405, 5503]) assert.ok(step.when.some((p) => p.k === 'turnedin' && p.neg && [].concat(p.q).includes(q)));
	}
	for (const list of [horde, route('alliance/50-60/04-western-plaguelands')]) {
		const farms = list.filter(({ goal }) => goal.t === 'collect' && goal.optional && [12840, 12841].includes(goal.item));
		assert.ok(farms.length >= 2);
		for (const { step } of farms) assert.ok(step.goals.some((g) => g.t === 'equip' && g.item === 12846 && g.optional));
	}
});

test('Chef Jessen is on the inn floor with Kelly at both visits (#7079)', { skip }, () => {
	const visits = route('alliance/30-40/01-hillsbrad-foothills').filter(({ goal }) => goal.quest === 555 && goal.npc === 2430);
	assert.deepEqual(visits.map(({ goal }) => goal.t), ['accept', 'turnin']);
	for (const { step, goal } of visits) {
		assert.match(goal.note, /ground floor/);
		assert.doesNotMatch(step.note || '', /Jessen upstairs/);
	}
});

test('Sunnyglade sends outdoor players to the door and keeps the basement book separate (#7078)', { skip }, () => {
	const list = route('horde/40-50/01b-riverglades');
	const i = list.findIndex(({ goal }) => goal.item === 278868);
	const { step, goal } = list[i - 1];
	assert.ok(step.when.some((p) => p.k === 'indoors' && p.neg));
	assert.deepEqual([goal.t, goal.map, goal.x, goal.y, goal.f || 'l'], ['goto', 2548, 45.68, 51.19, 'l']);
	const book = list[i].goal;
	assert.deepEqual([book.quest, book.oi, book.x, book.y, book.f || 'l'], [97884, 1, 46.9, 49.9, 'l']);
	assert.match(book.note, /basement/);
});

test('Valuable Vantages uses all three recorded vial positions (#6636)', { skip }, () => {
	const list = route('horde/30-40/01-hillsbrad-foothills');
	const vials = list.filter(({ goal }) => goal.t === 'use' && goal.quest === 98095);
	assert.deepEqual(vials.map(({ goal: g }) => [g.oi, g.map, g.x, g.y, g.f || 'l']).sort(), [
		[1, 1416, 38.6, 94.8, 'l'], [2, 1424, 71.6, 30.2, 'l'], [3, 1424, 74.1, 73.4, 'l'],
	]);
});

test('Stormwind accepts arrival at the trainer-side anvil and retains the other workshop (#7069)', { skip }, () => {
	const { runAddon } = require('./helpers/lua');
	const { TEST_PACK, TEST_SOURCE } = require('./helpers/packs');
	const { luaValue } = require('../tools/lib/playtest');
	let anvil;
	for (const guide of ['blacksmithing', 'mining-blacksmithing', 'engineering', 'mining-engineering']) {
		const stations = route('professions/' + guide).filter(({ goal }) => goal.t === 'goto' && goal.text === 'Anvil');
		assert.equal(stations.length, guide.endsWith('engineering') ? 29 : 36);
		for (const { goal } of stations) {
			anvil ??= goal;
			const city = goal.candidates.filter((c) => c.map === 1453);
			for (const [x, y] of [[59.8, 33.9], [63.8, 37.1]]) assert.ok(city.some((c) => c.x === x && c.y === y && (c.f || 'l') === 'l'));
		}
	}
	const { emitted } = runAddon({
		stubs: ['stub_world.lua'],
		before: `
local w = stub.world
w.addMap(1453, { name = "Stormwind City", c = 0, top = -7995.83, bottom = -9154.17, left = 1722.92, right = -14.584 })
w.race, w.raceName, w.faction, w.class, w.className = "Human", "Human", "Alliance", "WARRIOR", "Warrior"
w.level = 20
w.moveTo(1453, 63.83, 37.14)
w.zone = "Stormwind City"
`,
		addons: [{ name: 'Polestar', files: ['Core/Core.xml'] }],
		script: `${TEST_PACK}
${TEST_SOURCE}

Polestar.RegisterGuide({ id = "test/anvil", pack = "test", title = "Blacksmithing", category = "Professions", minLevel = 1, maxLevel = 60, steps = {
	{ goals = { ${luaValue(anvil)} } },
	{ goals = { { t = "level", level = 60 } } },
} })
stub.login()
Polestar.Engine.SetGuide("test/anvil")
stub.advance(1.2)
emit({ step = Polestar.Engine.GetStepIndex() })`,
	});
	assert.equal(emitted[0].step, 2);
});

test('the Scarlet disguise comes from the Supply Locker before the equip step (#5888)', { skip }, () => {
	const list = route('class/rogue/the-eye-of-bhossca');
	const i = list.findIndex(({ goal }) => goal.t === 'equip' && goal.item === 210955);
	const { goal } = list[i - 1];
	assert.deepEqual([goal.t, goal.item, goal.map], ['collect', 210955, 1420]);
	assert.ok(Math.hypot(goal.x - 81.09, goal.y - 32.12) < 0.1);
});

test('both net guides use the spawns near the reported catches (#5891, #5893)', { skip }, () => {
	for (const [oi, id, map, x, y] of [[1, '40-50/01-stranglethorn-vale', 1434, 43.77, 18.54], [2, '30-40/05-arathi-highlands', 1417, 30.68, 28.42]]) {
		for (const guide of ['collectibles/pets/weevil-k-neevil', 'alliance/' + id]) {
			const { goal } = route(guide).find(({ goal }) => goal.quest === 93176 && goal.oi === oi && goal.t === 'use');
			assert.deepEqual([goal.item, goal.map, goal.x, goal.y, goal.f || 'l'], [213562, map, x, y, 'e']);
		}
	}
});

test('local farms cover every wolf, ooze, chimaera, owl and ice elemental spawn', { skip }, () => {
	for (const [guide, id, count] of [
		['horde/50-60/02-felwood', 277959, 109],
		['horde/50-60/01-un-goro-crater', 12235, 82],
		['50-60/mount-hyjal', 281241, 83],
		['50-60/mount-hyjal', 281242, 79],
		['alliance/dwarf/01-dun-morogh', 276003, 86],
		['alliance/gnome/01-dun-morogh', 276003, 86],
	]) {
		const farms = route(guide).filter(({ goal: g }) => (g.t === 'kill' && g.npc === id) || (g.t === 'collect' && g.item === id));
		assert.ok(farms.length);
		for (const { goal } of farms) {
			assert.equal(goal.spots.reduce((sum, spot) => sum + spot.n, 0), count, guide + ' ' + id);
		}
	}
});
