'use strict';
// QoL/Space.lua: BAG_SPACE (the guide window lays out again, the buttons refresh in full) goes out when something
// shown changes. While the bags are not low nothing shows the free count (the bag button and the banner come only
// when they are low), so a free-slot change there fires nothing; crossing the line, and every change while low, still do.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const FILES = { name: 'Polestar', files: ['Core/Init.lua', 'Core/Compat.lua', 'Theme/Theme.xml', 'QoL/QoL.xml'] };

function qol(body) {
	return runAddon({ stubs: ['stub_qol.lua'], addons: [FILES], login: true, script: `
local q, S = stub.qol, Polestar.QoL.Space
q.bags[0].size = 10
local fired = 0
Polestar.On("BAG_SPACE", function() fired = fired + 1 end)
-- n slots of bag 0 filled with white items, as one bag event.
local function fill(n)
	for slot = 1, 10 do q.bags[0].slots[slot] = nil end
	for slot = 1, n do q.addItem(0, slot, 100 + slot) end
	stub.fire("BAG_UPDATE_DELAYED"); stub.runTimers()
end
local function count(f) local before = fired; f(); return fired - before end
fill(0)
${body}` }).emitted;
}

test('while the bags are not low a free-slot change fires no BAG_SPACE, and the count is still read', () => {
	const [out] = qol(`
local a = count(function() fill(1) end)
local b = count(function() fill(4) end)
local c = count(function() fill(7) end)
local free, total = S.Free()
emit({ a = a, b = b, c = c, free = free, total = total, low = S.Low() })`);
	assert.deepEqual(out, { a: 0, b: 0, c: 0, free: 3, total: 10, low: false });
});

test('crossing the line fires, and so does every change while the bags are low', () => {
	const [out] = qol(`
fill(5)
local into = count(function() fill(8) end)  -- 2 free: low
local lower = count(function() fill(9) end) -- 1 free
local same = count(function() fill(9) end)
local out = count(function() fill(5) end)   -- 5 free: not low again
local after = count(function() fill(6) end)
emit({ into = into, lower = lower, same = same, out = out, after = after })`);
	assert.deepEqual(out, { into: 1, lower: 1, same: 0, out: 1, after: 0 });
});

test('the threshold changing moves the line, and the banner and button read the live count', () => {
	const [out] = qol(`
fill(6) -- 4 free
local before = count(function() Polestar.Set("qol.bagsLow", 4); stub.runTimers() end)
local free = S.Free()
emit({ before = before, low = S.Low(), free = free })`);
	assert.deepEqual(out, { before: 1, low: true, free: 4 });
});
