'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

function follow(script) {
	return runAddon({
		addons: [{ name: 'Polestar', files: ['Core/Init.lua', 'Nav/Nav.lua', 'Nav/Follow.lua'] }],
		script: `
			local F = Polestar.Nav.follow
			local function path(xs, ys, zs, reach)
				local n, s = #xs, {}
				local left = { [n] = 0 }
				for i = n - 1, 1, -1 do
					left[i] = left[i + 1] + math.sqrt((xs[i + 1] - xs[i])^2 + (ys[i + 1] - ys[i])^2)
				end
				F.Reset(s)
				F.Mark(xs, ys, zs, left, n, s)
				return function(x, y, stop)
					return F.Step(xs, ys, zs, left, n, s, x, y, stop, nil, nil, false, reach)
				end
			end
			${script}
		`,
	}).emitted[0];
}

test('the arrow leads around a hairpin before turning back along the far side', () => {
	const walk = follow(`
		-- Two parallel corridors separated by a wall ending at x = 30.
		local function clear(x, y, tx, ty)
			if y >= 2 or ty <= 2 then return true end
			return x + (tx - x) * (2 - y) / (ty - y) >= 30 - 1e-7
		end
		local aim = path({0, 30, 30, -10}, {0, 0, 9, 9}, {0, 0, 0, 0}, clear)
		local x, y = 22, 0
		for i = 1, 50 do
			local ax, ay = aim(x, y)
			if not ax then break end
			assert(clear(x, y, ax, ay), "aim through wall at " .. x .. ", " .. y)
			local d = math.sqrt((ax - x)^2 + (ay - y)^2)
			assert(d > 0.01, "stalled at the bend")
			local t = math.min(1, 1.4 / d)
			x, y = x + (ax - x) * t, y + (ay - y) * t
		end
		emit({ x = x, y = y })
	`);
	assert.ok(Math.hypot(walk.x + 10, walk.y - 9) <= 5, 'follow the return leg to its end');
});

test('a folded staircase keeps the descent ahead even when a line across floors looks clear', () => {
	const [x, y] = follow(`
		local aim = path({0, 20, 20, 16, 16, 12, 12, 12, 8, 0, 0, -36},
			{0, 0, 4, 4, 0, 0, 4, 4, -4, -4, -12, -12},
			{64, 62, 62, 60, 60, 59, 58, 56, 57, 57, 57, 57}, function() return true end)
		emit({ aim(6, 0) })
	`);
	assert.ok(x >= 16 && y >= 0, `aim toward the stairs before doubling back (${x}, ${y})`);
});

test('a short turn back down the Undercity ramp never aims at the player’s feet', () => {
	const [x, y] = follow(`
		local aim = path({0, 0, 0, -8, -12}, {4, 0, 4, 0, -21}, {-51, -55, -54, -58, -62})
		emit({ aim(0, 2 + 1e-12) })
	`);
	assert.deepEqual([x, y], [0, 0], 'reach the turn before heading back');
});

test('coincident landing points give way to the next drop only at the bend', () => {
	const { before, near, on } = follow(`
		local aim = path({0, 20, 20, 0, -30}, {0, 0, 0, 10, 10}, {10, 10, 7, -20, -20})
		local before = { aim(12, 0) }
		local near = { aim(19.99, 0) }
		local on = { aim(20 - 1e-10, 0) }
		emit({ before = before, near = near, on = on })
	`);
	assert.deepEqual(before, [20, 0]);
	assert.deepEqual(near, [0, 10], 'a fraction of a yard short is already on the landing');
	assert.deepEqual(on, [0, 10], 'leave the landing and stop at the floor change');
});
