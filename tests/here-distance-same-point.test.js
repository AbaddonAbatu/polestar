'use strict';
// Own.hereDistance (the while-here poll) measures a work goal's spots from the player's world point. While the
// player stands on the same point it keeps the nearest spot it found (the spots, their levels and their resolved
// places do not change under one list); a step, a level cap that moves, or another spots list measures again.
// The count: how often the spots' own `lvl` is read (once per spot per measure) over polls of a standing player.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

// Map 1429 is 3000 yd wide: 1 of x is 30 yd. The goal's spots sit at x 40 (west) and x 60 (east), y 50.
const SCRIPT = `
w = stub.world
w.addMap(1429, { name = "Elwynn Forest", c = 0, left = 1500, right = -1500, top = 500, bottom = -1500 })
w.moveTo(1429, 41, 50)
w.setLevel(8)
Polestar.RegisterPack({ addon = "Polestar_Test", id = "test", format = 1, title = "Test", author = "Test", version = "1", license = "MIT" })
Polestar.Set("behavior.suggestFrom", "test")
local west, east, high = { x = 40, y = 50, r = 5 }, { x = 60, y = 50, r = 5 }, { x = 45, y = 50, r = 5, lvl = 30 }
Polestar.RegisterGuide({ id = "test/lvl", pack = "test", title = "Leveling", category = "Leveling", minLevel = 1, maxLevel = 60,
	steps = {
		{ goals = { { t = "task", text = "Wait for the boat" } } },
		{ goals = { { t = "kill", quest = 1452, target = "Boar", npc = 5260, count = 1, map = 1429, x = 40, y = 50,
			spots = { west, east, high } } } },
	} })
stub.login()
w.accept(1452, { 1 }, "Boars")
Polestar.Set("behavior.whileHereTurnins", true); Polestar.Set("ui.shown", true)
stub.fire("QUEST_LOG_UPDATE"); stub.advance(0.6)
E = Polestar.Engine
E.OpenTab("test/lvl", true)
stub.advance(0.6); stub.advance(0.6)
reads = 0
-- Only the reads made by Own.hereDistance count (other readers of the spots poll too).
local probe = { __index = function(_, k)
	if k == "lvl" then
		local info = debug.getinfo(2, "n")
		if info and info.name == "hereDistance" then reads = reads + 1 end
	end
end }
setmetatable(west, probe); setmetatable(east, probe)
-- Polls of a player standing on x; the reads Own.hereDistance made.
function poll(x, n)
	w.moveTo(1429, x, 50)
	reads = 0
	for _ = 1, n or 6 do stub.advance(1.1) end
	return reads
end
-- The yards the line shows to its nearest spot.
function yards()
	for _, v in ipairs(E.GetWhileHereList()) do if v.quest == 1452 then return v.yards end end
end
`;

const run = (script) => runAddon({ stubs: ['stub_world.lua'], addons: ['Polestar'], script: `${SCRIPT}\n${script}` }).emitted[0];

test('a standing player measures the goal\'s spots once, not on every poll', () => {
	const out = run(`
local first = poll(41, 1)
local still = poll(41, 8)
emit({ first = first, still = still })`);
	assert.ok(out.still <= 4, `${out.still} spot level reads over 8 polls of a standing player (at most 4, a few for the poll in flight)`);
});

test('moving to another point measures again and the nearest spot follows the player', () => {
	const out = run(`
poll(41, 4)
local west = yards()
local moved = poll(59, 4)
local east = yards()
poll(41, 4)
emit({ west = west, east = east, moved = moved, back = yards() })`);
	assert.equal(out.west, 30, 'one step east of the west spot');
	assert.equal(out.east, 30, 'one step west of the east spot');
	assert.ok(out.moved > 0, 'a new point reads the spots');
	assert.equal(out.back, 30);
});

test('a spot above the level cap counts once the player has levelled into it, on the same point', () => {
	const out = run(`
poll(45.2, 4)
local capped = yards()
w.setLevel(29)
poll(45.2, 4)
emit({ capped = capped, risen = yards() })`);
	assert.ok(out.capped > 100, `the spot at 45 (level 30) is left out at level 8: ${out.capped} yd to the west spot`);
	assert.ok(out.risen < 10, `at level 29 it is in: ${out.risen} yd`);
});
