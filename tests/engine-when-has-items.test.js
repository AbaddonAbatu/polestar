'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');
const { TEST_PACK, TEST_SOURCE } = require('./helpers/packs');

const before = `
local w = stub.world
w.race, w.faction, w.class, w.level = "Human", "Alliance", "WARRIOR", 17
`;

test('Flask of Oil is protected while gathering five for Keeper of the Flame, then released', () => {
	const [ahead, open, done] = runAddon({
		stubs: ['stub_world.lua'], before,
		addons: ['Polestar', 'Polestar_Guides', 'Polestar_Guides_Alliance'],
		script: `
local w, E, Q = stub.world, Polestar.Engine, Polestar.QoL
stub.login()
w.addItem(814, 1)
Q.Client.SlotInfo = function() return { itemID = 814, quality = 0, stackCount = 1 } end
Q.Client.SlotQuest = function() return false end
Q.Client.SlotSellPrice = function() return 1 end
local function check()
	stub.advance(1)
	local block = Q.KeptLines(814)
	emit({ line = block and block.lines[1][1] or false, kept = Q.Kept(814) or false,
		sell = Q.Vendor.JunkAt(0, 1) or false })
end
assert(E.SetGuide("forever/alliance/03-darkshore"))
check()
assert(E.SetGuide("forever/alliance/03-loch-modan"))
Q.Marks.Set(814, "junk")
check()
w.turnIn(103)
check()
`,
	}).emitted;
	assert.match(ahead.line, /Loch Modan.*Keeper of the Flame.*x5/);
	assert.equal(ahead.sell, false);
	assert.match(open.line, /Loch Modan.*step \d+.*Keeper of the Flame.*x5/);
	assert.ok(open.kept > 0);
	assert.equal(open.sell, false);
	assert.deepEqual(done, { line: false, kept: false, sell: 814 });
});

function run(script) {
	return runAddon({
		stubs: ['stub_world.lua'], before,
		addons: [{ name: 'Polestar', files: ['Core/Core.xml'] }],
		script: `
${TEST_PACK}
${TEST_SOURCE}
local E, w = Polestar.Engine, stub.world
local function register(id, steps, nextId)
	table.insert(steps, 1, { goals = { { t = "level", level = 20 } } })
	assert(Polestar.RegisterGuide({ id = id, pack = "test", title = id, minLevel = 1, maxLevel = 60,
		faction = "Alliance", next = nextId, steps = steps }))
end
local function open(id) assert(E.SetGuide(id)) stub.advance(1) end
${script}`,
	}).emitted;
}

test('both scans exclude negative, ineligible and completed steps, including after a cached lookup', () => {
	const out = run(`
local steps = {}
local function add(item, only, goalOnly, neg)
	steps[#steps + 1] = { when = { { k = "has", item = item, n = 1, neg = neg } }, only = only,
		goals = { { t = "accept", quest = item, title = "Quest", only = goalOnly } } }
end
add(1, nil, nil, true)
add(2, { classes = { "MAGE" } })
add(3, { races = { "Orc" } })
add(4, nil, { factions = { "Horde" } })
add(5, nil, { classes = { "MAGE" } })
add(6)
add(7)
add(8)
add(9)
steps[9].goals[1].item = 9
w.addItem(9, 1)
add(10)
steps[10].when[2] = { k = "turnedin", neg = true, q = 6 }
add(11, { factions = { "Horde" } })
add(12, nil, { races = { "Orc" } })
steps[13] = {
	when = { { k = "has", item = 12713, n = 1 }, { k = "knows", neg = true, spell = 16725 } },
	goals = { { t = "use", item = 12713, itemName = "Plans" } }
}
w.learnSpell(16725)
w.complete({ 6, 9 })
register("test/start", {}, "test/next")
register("test/next", steps)
stub.login()
local function check()
	local list, kept = {}, {}
	for i = 1, 12 do
		if E.ItemGuides(i) then list[#list + 1] = i end
		if E.KeptItems()[i] then kept[#kept + 1] = i end
	end
	assert(not E.ItemGuides(12713) and not E.KeptItems()[12713])
	emit({ list, kept })
end
open("test/start")
check()
w.turnIn(7)
stub.advance(1)
check()
open("test/next")
check()
w.turnIn(8)
stub.advance(1)
check()
`);
	assert.deepEqual(out, [[[7, 8], {}], [[8], {}], [[8], [8]], [{}, {}]]);
});

test('a skipped item starter in a background tab stays out of the cached list', () => {
	const out = run(`
register("test/start", {}, "test/next")
register("test/next", {
	{ when = { { k = "has", item = 8705, n = 1 } },
		goals = { { t = "accept", quest = 2766, item = 8705, title = "Quest", optional = true } } }
})
stub.login()
open("test/start")
local function check()
	stub.advance(1)
	local list = E.ItemGuides(8705)
	emit({ list and #list or 0, E.KeptItems()[8705] or false })
end
check()
E.OpenTab("test/next", true)
check()
assert(E.SkipGoal(2, 1))
E.SelectTab(1)
check()
`);
	assert.deepEqual(out, [[1, false], [1, 2], [0, false]]);
});

test('every shipped has condition, including deferred guides, keeps exactly the positive items', () => {
	const [totals] = run(`
-- Isolate the predicates from ordinary item goals and character restrictions.
-- Otherwise an accept from the same item could hide a missed condition.
local steps, expected = {}, {}
local positive, negative, distinct = 0, 0, 0
local registerGuide, retire = Polestar.RegisterGuide, Polestar.RetireGuides
Polestar.RetireGuides = function() end
Polestar.RegisterGuide = function(g)
	for _, step in ipairs(assert(Polestar.Guides.ReadSteps(g))) do
		local conditions = {}
		for _, p in ipairs(step.when or {}) do
			if p.k == "has" then
				conditions[#conditions + 1] = p
				if p.neg then negative = negative + 1
				else
					positive = positive + 1
					if not expected[p.item] then distinct = distinct + 1 end
					expected[p.item] = expected[p.item] or #steps + 2
				end
			end
		end
		if #conditions > 0 then steps[#steps + 1] = { when = conditions, goals = { { t = "level", level = 21 } } } end
	end
end
for _, suffix in ipairs({ "", "_Alliance", "_Horde" }) do
	dofile("addon/Polestar_Guides" .. suffix .. "/Guides.lua")
end
Polestar.RegisterGuide, Polestar.RetireGuides = registerGuide, retire
register("test/start", {}, "test/items")
register("test/items", steps)
stub.login()
open("test/start")
for _, step in ipairs(steps) do
	for _, p in ipairs(step.when or {}) do
		local list = E.ItemGuides(p.item)
		assert((list and #list == 1 or false) == (expected[p.item] ~= nil), p.item)
	end
end
open("test/items")
local kept = E.KeptItems()
for item, s in pairs(expected) do assert(kept[item] == s, item) end
for item, s in pairs(kept) do assert(expected[item] == s, item) end
emit({ positive, negative, distinct })
`);
	assert.ok(totals[0] > 40 && totals[1] > 0 && totals[2] > 40);
});
