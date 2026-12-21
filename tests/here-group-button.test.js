'use strict';
// A While you're here row whose quest wants a group gets the group finder's button, as a step goal's row does
// (UI/GuideFrameHere.lua GF.HereFinder, Quests/GroupFinder.lua GroupFinder.SuggestionWanted; #6839). Found in game:
// quest 3372, "Collect Mysterious Artifact from Twilight Artifact" among the Slag Pit's elites, had no way to the
// finder from its row.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runAddon } = require('./helpers/lua');

// The real While you're here row (here-hand-set.test.js's guide: Marshal Dughan's hand-in, 60 yd off).
const HERE = fs.readFileSync(path.join(__dirname, 'here-hand-set.test.js'), 'utf8').match(/const SCRIPT = `([\s\S]*?)`;/)[1];

const row = (wanted) => runAddon({ stubs: ['stub_world.lua'], addons: ['Polestar'], script: `${HERE}
local G = Polestar.GroupFinder
local asked, found = {}, {}
G.SuggestionWanted = function(q, goal) asked[#asked + 1] = { q = q, goal = goal ~= nil } return ${wanted} end
G.FindFor = function(q) found[#found + 1] = q end
GF.HereChanged(); GF.Layout(); stub.advance(0.5)
local r = GF.here.Rows[1]
local b = r.psFinder
local shown = b and b:IsShown() or false
if shown then stub.mouseClick(b, nil, "LeftButton") end
local right = shown and r.Dist:GetRight() and b:GetLeft() and r.Dist:GetRight() <= b:GetLeft() + 0.5
emit({ shown = shown, found = found, asked = asked[#asked], distLeftOfIt = shown and right or nil })` }).emitted[0];

test('a suggestion whose quest wants a group shows the button; a click opens the finder for that quest', () => {
	const out = row('true');
	assert.equal(out.shown, true);
	assert.deepEqual(out.found, [100], 'Find a group for its quest');
	assert.deepEqual(out.asked, { q: 100, goal: true }, 'asked with the quest and its goal');
	assert.equal(out.distLeftOfIt, true, 'the distance stands left of the button, not under it');
});

test('a suggestion whose quest wants no group shows none', () => {
	assert.equal(row('false').shown, false);
});

// When the button is wanted (the quest in the log, open, wanting a group; the switches on).
const SETUP = `
w = stub.world
w.addMap(1429, { name = "Elwynn Forest", c = 0, left = 1500, right = -1500, top = 500, bottom = -1500 })
w.moveTo(1429, 48.5, 42.5)
w.accept(7, { { text = "Mysterious Artifact: 0/1", required = 1 } }, "The Slag Pit")
stub.advance(1)
G = Polestar.GroupFinder
Polestar.Codex.Quest = function(id) return id == 7 and { kind = KIND } or nil end
`;
const wanted = (kind, extra) => runAddon({
	stubs: ['stub_world.lua', 'stub_party.lua', 'stub_groupfinder.lua'], addons: ['Polestar'], login: true,
	script: `KIND = ${kind ? `"${kind}"` : 'nil'}
${SETUP}
${extra || ''}
emit(G.SuggestionWanted(7, { t = "collect", quest = 7, from = "Twilight Artifact", fromKind = "object" }) and true or false)`,
}).emitted[0];

test('the button is wanted for a quest the Codex marks group-elite, dungeon or raid, and not for a solo one', () => {
	assert.equal(wanted('group-elite'), true);
	assert.equal(wanted('dungeon'), true);
	assert.equal(wanted(null), false);
});

test('no button with the finder off or for a quest not in the log; the opening-near switch does not hide it', () => {
	assert.equal(wanted('group-elite', 'Polestar.Set("groupFinder.enabled", false)'), false);
	assert.equal(wanted('group-elite', 'Polestar.Set("groupFinder.pickedSuggestion", false)'), true);
	assert.equal(runAddon({
		stubs: ['stub_world.lua', 'stub_party.lua', 'stub_groupfinder.lua'], addons: ['Polestar'], login: true,
		script: `KIND = "group-elite"\n${SETUP}\nemit(G.SuggestionWanted(8, nil) and true or false)`,
	}).emitted[0], false);
});
