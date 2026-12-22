'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { runAddon, tocFiles, ADDONS } = require('./helpers/lua');
const { navParts } = require('../tools/lib/nav/parts');

test('Riverglades outdoor starts stay above the underground route (#6227)', () => {
	const parts = navParts(path.join(ADDONS, 'Polestar_Nav'));
	const { emitted } = runAddon({
		stubs: ['stub_world.lua', 'stub_encoding.lua', 'stub_packs.lua'],
		before: parts.map(n => `stub.packs[${JSON.stringify(n)}]={${tocFiles(n).map(p => JSON.stringify(p)).join(',')}}`).join('\n'),
		addons: ['Polestar', 'Polestar_Nav'], login: true,
		script: `
			local p, C = Polestar_NavEngine, Polestar.Compat
			IsIndoors = function() return false end
			C.GetPlayerUnitPosition = function() end
			C.GetPlayerWorldPosition = function() return 0 end
			Polestar.Nav.Path = p
			-- Riverglades (2548), using the live zone bounds in TravelData.
			local function at(x,y)
				return {x=-6466.666 - 3233.334*y/100, y=-1891.666 - 4850*x/100}
			end
			local goal = at(46,54)
			local function walk(from)
				local line, why, _, job = p.FindSync(0,from,goal,{profile="Horde"})
				assert(line,why)
				emit({line[1].z,job.yards})
			end
			local a,b = at(46.66,50.91),at(47,52)
			local function probe(point)
				local start
				p.Find = function(_,from) start=from end
				Polestar.Nav.walk.Probe(0,point.x,point.y,goal.x,goal.y,nil,function() end)
				walk(assert(start))
			end
			probe(a)
			probe(b)
			a.indoors,a.z = false,-48.787
			walk(a)
			a.z,a.indoors = nil,true
			walk(a)
			a.indoors,a.floors = false,{-48.787}
			walk(a)`,
	});
	const [[z, yards], [roundedZ, roundedYards], ...underground] = emitted;
	assert.ok(Math.abs(z - 28.686) < 0.1 && Math.abs(yards - 124) < 2, JSON.stringify(emitted));
	assert.ok(roundedZ > 0 && roundedYards < 100);
	for (const [height] of underground) assert.ok(Math.abs(height + 48.787) < 0.1);
});
