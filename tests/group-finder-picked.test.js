'use strict';
// The group finder and a While you're here suggestion the player clicked (GroupFinder/Step.lua,
// ns.PickedSuggestionQuest, #6839; groupFinder.pickedSuggestion, on by default):
// its quest wants a group (an elite goal), so near it the panel opens as for the live step (Nearby.lua,
// with Open the finder near my quest on) and Find a group searches it (Quests.Relevant). The live step
// here has no quest worth a group; the arrow's distance is a fixed 50 yd.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const SETUP = `
w = stub.world
w.addMap(1429, { name = "Elwynn Forest", c = 0, left = 1500, right = -1500, top = 500, bottom = -1500 })
w.moveTo(1429, 48.5, 42.5)
w.accept(7, { { text = "Kobold Vermin slain: 0/10", required = 10 } }, "Kobold Camp Cleanup")
stub.advance(1)
GF = Polestar.GroupFinder
GF.Private.PolestarStepQuests = function() return {} end
Polestar.Nav.GetDistance = function() return 50 end
Polestar.Set("groupFinder.openNear", true)
`;

const run = (party, setup) => runAddon({
	stubs: ['stub_world.lua', 'stub_party.lua', 'stub_groupfinder.lua'], addons: ['Polestar'], login: true,
	script: `${SETUP}
Polestar.Engine.AimedWhileHere = function() return { quest = 7 }, ${party} end
${setup}
stub.advance(5)
local rel = {}
for _, q in ipairs(GF.Private.Quests.Relevant()) do rel[#rel + 1] = q.id end
emit({ open = GF.Private.UI.IsShown() and true or false, relevant = table.concat(rel, ",") })`,
}).emitted[0];

test('a picked suggestion for an elite opens the finder near it and is searched', () => {
	assert.deepEqual(run('{ party = { kind = "elite" } }', ''), { open: true, relevant: '7' });
});

test('Free mode\'s line: an item from an elite enemy (its source\'s rank) opens it too', () => {
	assert.deepEqual(run('{ t = "collect", source = { name = "Overseer Maltorius", enemy = true, rank = 1 } }', ''), { open: true, relevant: '7' });
	assert.deepEqual(run('{ t = "collect", source = { name = "Kobold Vermin", enemy = true } }', ''), { open: false, relevant: '' }, 'a plain enemy');
	// As Free mode's goal really is (quest 7701, WANTED: Overseer Maltorius): the dropper's rank as fromRank.
	assert.deepEqual(run('{ t = "collect", quest = 7701, from = "Overseer Maltorius", fromKind = "npc", fromRank = 1 }', ''), { open: true, relevant: '7' });
});

test('with the switch off, or a suggestion that wants no group, nothing changes', () => {
	assert.deepEqual(run('{ party = { kind = "elite" } }', 'Polestar.Set("groupFinder.pickedSuggestion", false)'), { open: false, relevant: '' });
	assert.deepEqual(run('{}', ''), { open: false, relevant: '' });
	assert.deepEqual(run('{ party = { kind = "elite", near = true } }', ''), { open: false, relevant: '' }, 'elites merely nearby');
});

// Found in game 2026-12-21: quest 3372, "Collect Mysterious Artifact from Twilight Artifact" in the Slag Pit.
const SLAG = '{ t = "collect", quest = 3372, from = "Twilight Artifact", fromKind = "object" }';
const codex = kind => `Polestar.Codex.Quest = function(id) return id == 7 and { kind = ${kind ? `"${kind}"` : 'nil'} } or nil end`;

test('a suggestion whose quest the Codex marks group-elite, dungeon or raid opens it, though its item lies on an object', () => {
	assert.deepEqual(run(SLAG, codex('group-elite')), { open: true, relevant: '7' });
	assert.deepEqual(run(SLAG, codex('dungeon')), { open: true, relevant: '7' });
	assert.deepEqual(run(SLAG, codex('raid')), { open: true, relevant: '7' });
	assert.deepEqual(run(SLAG, codex(null)), { open: false, relevant: '' }, 'a solo quest');
	assert.deepEqual(run(SLAG, codex('class')), { open: false, relevant: '' }, 'a class quest');
});

test('with the step\'s quests already handled, the debug still says why the clicked suggestion did not join', () => {
	const out = runAddon({
		stubs: ['stub_world.lua', 'stub_party.lua', 'stub_groupfinder.lua'], addons: ['Polestar'], login: true,
		script: `${SETUP}
w.accept(8, { { text = "Elite slain: 0/1", required = 1 } }, "Group Thing")
GF.Private.Quests.Kind = function(id) return id == 8 and "g" or nil end
GF.Private.PolestarStepQuests = function() return { 8 } end
Polestar.Set("groupFinder.debug", true)
local lines = {}
local print0 = GF.Private.Debug
GF.Private.Debug = function(fmt, ...) lines[#lines + 1] = string.format(fmt, ...) end
stub.advance(5)
GF.Private.UI.Hide()
Polestar.Engine.AimedWhileHere = function() return { quest = 7 }, ${SLAG} end
${codex(null)}
stub.advance(5)
emit(lines)`,
	}).emitted[0];
	assert.ok(out.some(l => /already opened for 8; the clicked suggestion: quest 7 wants no group \(codex kind solo/.test(l)), out.join('\n'));
});
