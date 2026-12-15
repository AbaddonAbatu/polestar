'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runAddon } = require('./helpers/lua');
const { tmpdir } = require('./helpers/tmp');
const { CellGrid, buildHpa, encodeMaps, packFiles } = require('../tools/lib/nav/pack');
const { CLASS } = require('../tools/lib/nav/costs');

// Two ramps under rock, a level city hall and a passage with a right angle.
// Each has a walkable surface high above it in the same map cells.
function passages() {
	const C = 32;
	const cg = new CellGrid({ C, NX: 1, NY: 1, CX0: 0, CY0: 0 });
	const cl = cg.cluster(0);
	function add(line, cls) {
		let previous;
		for (const [x, y, z] of line) {
			const cell = x * C + y;
			cl.val[cell] = 1;
			cl.cls[cell] = cls;
			cl.zq[cell] = z / 2;
			if (previous !== undefined) cg.join(previous, cell);
			previous = cell;
		}
	}
	const rise = n => 4 * Math.min(6, Math.max(0, n));
	add(Array.from({ length: 27 }, (_, i) => [2 + i, 16, 10 + rise(i - 6) + rise(i - 18)]), CLASS.INDOOR);
	add(Array.from({ length: 9 }, (_, i) => [2 + i, 4, 500]), CLASS.CITY);
	add(Array.from({ length: 9 }, (_, i) => [2 + i, 24, i === 4 ? 504 : 500]), CLASS.CITY);
	add(Array.from({ length: 9 }, (_, i) => [2 + i, 28, 500]), CLASS.CITY);
	cl.cls[6 * C + 28] = CLASS.INDOOR;
	add([[4, 10, 10], [5, 10, 10], [5, 11, 10], [5, 12, 10], [5, 13, 10]], CLASS.INDOOR);
	cl.floorStart = 0;
	for (let cell = 0; cell < C * C; cell++) if (cl.val[cell]) cg.addFloor(cell, 1, 560, 0);
	cl.floorEnd = cg.floorCell.length;
	cg.finish();
	const { files } = packFiles({ map: 0, cg, maps: encodeMaps(cg, buildHpa(cg)), global: 'PolestarPathData', gen: '-- test passages' });
	const dir = tmpdir('polestar-pass-');
	return files.map(([name, text]) => {
		const file = path.join(dir, name);
		fs.writeFileSync(file, text);
		return file;
	});
}

const maps = passages();
function walk(script) {
	return runAddon({
		stubs: ['stub_encoding.lua'],
		addons: [{ name: 'Polestar_Nav', files: [...maps, 'Routing/Costs.lua', 'Routing/Doorways.lua',
			'Routing/PathGrid.lua', 'Routing/Path.lua', 'Routing/PathJobs.lua', 'API.lua'] }],
		script: `
		local P, cell = Polestar_NavEngine, 1600 / 3 / PolestarPathData[0].cells
		local function at(x, y, z) return { x=x*cell, y=y*cell, z=z } end
		local function cover(a, b, opts)
			local points, reason
			P.Find(0, a, b, function(line, why) points, reason = line, why end, opts)
			for i = 1, 50 do if points then break end; stub.advance(.05) end
			assert(points, reason)
			local result = {}
			for i, p in ipairs(points) do result[i] = p.covered or false end
			return result
		end
		` + script,
	}).emitted[0];
}

test('the middle of a ramp under a mountain stays in the passage', () => {
	const flags = walk('emit(cover(at(2.5,16.5,10), at(28.5,16.5,58)))');
	assert.ok(flags.length >= 6);
	assert.ok(flags.every(Boolean));
});

test('a level city hall stays open with or without a goal height', () => {
	const flags = walk(`
		local a = at(2.5,4.5,500)
		emit({cover(a, at(10.5,4.5,500)), cover(a, at(10.5,4.5))})
	`);
	assert.deepEqual(flags, [[false, false], [false, false]]);
});

test('a city walk across steps or an indoor passage keeps its cover even between level pins', () => {
	const flags = walk(`
		emit({cover(at(2.5,24.5,500), at(10.5,24.5)), cover(at(2.5,28.5,500), at(10.5,28.5,500))})
	`);
	for (const route of flags) assert.ok(route.length >= 2 && route.every(Boolean), JSON.stringify(flags));
});

test('an extra checked step onto a cell centre keeps the passage entrance', () => {
	const flags = walk(`
		local a, b = at(4.35,10.35,10), at(5.5,13.5,10)
		Polestar = {Nav = {danger = {Blocked = function(map, x, y, tx, ty)
			if math.abs(x-a.x) < .01 and math.abs(tx-5.5*cell) < .01 then return "wall" end
		end}}}
		P.FinalDrySight = function() return true end
		emit(cover(a, b, {profile="Alliance", walkLevel=60}))
	`);
	assert.deepEqual(flags, [true, true, true, true]);
});
