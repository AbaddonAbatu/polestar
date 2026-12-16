'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runAddon } = require('./helpers/lua');
const { luaLiteral } = require('../tools/lib/travel/route');
const { queries, segments } = require('../tools/lib/nav/eval/world-replay');
const { encode, needed } = require('../tools/lib/nav/eval/world-grid');
const { FLAG, firstOf } = require('../tools/lib/nav/grid/format');

const from = { x: 25, y: 1, z: 8 };
const to = { x: -26, y: 1, z: 14 };
const sample = { id: 'plain', from, to, c: 1 };

test('world cases yield independent directed queries for each faction and starting height mode', () => {
	const jobs = queries([sample]);
	assert.deepEqual(
		jobs.map((q) => q.id),
		['plain:A:out:height', 'plain:A:back:height', 'plain:H:out:height', 'plain:H:back:height'],
	);
	assert.deepEqual(jobs[1].from, to);
	assert.deepEqual(jobs[1].to, from);
	const blind = queries([{ ...sample, oneWay: true }], { faction: 'Horde', blind: true });
	assert.equal(blind.length, 1);
	assert.equal(blind[0].id, 'plain:H:out:blind');
	assert.equal(blind[0].to.z, to.z);
	assert.equal(blind[0].from.z, from.z, 'retain the physical start while withholding it from the addon');
	assert.deepEqual([...needed(jobs).keys()].sort(), ['1_31_31', '1_31_32', '1_32_31', '1_32_32']);
});

test('reject ambiguous cases and invalid rates before starting a replay', () => {
	assert.throws(() => queries([sample, sample]), /duplicate/);
	assert.throws(() => queries([{ ...sample, id: 'bad\tkey' }]), /invalid/);
	assert.throws(() => queries([{ ...sample, from: { x: 0, y: 1 } }]), /coordinates/);
	assert.throws(() => queries([sample], { hz: 3 }), /rate/);
	assert.throws(() => queries([sample], { seconds: -1 }), /duration/);
	assert.throws(() => needed([{ ...sample, to: { x: 6040, y: 1, z: 12 } }]), /local/);
});

test('independent terrain checks skip rides, points without heights and stationary samples', () => {
	assert.deepEqual(
		segments('q', 1, 'route', [
			[0, 0, 0],
			[1, 0, 1],
			[1, 0, 1],
			[2, 0, 46, true],
			[2, 1, 46],
			[4, 1],
			[6, 1, 46],
		]),
		['q:route:1\t1\t0\t0\t0\t1\t0\t1', 'q:route:4\t1\t2\t0\t46\t2\t1\t46'],
	);
});

const reader = fs.readFileSync(path.join(__dirname, '../tools/lib/nav/eval/world-grid.lua'), 'utf8');
function step(script) {
	return runAddon({ addons: [], script: reader + '\n' + script }).emitted;
}

test('the surface reached by a link survives an overpass and cannot silently move onto its roof', () => {
	const count = new Uint8Array(256 ** 2);
	count.set([1, 2, 1]);
	const t = {
		n: 4,
		first: firstOf(count),
		z: [-3.5192, -3, 10, 11],
		flags: [FLAG.TERRAIN, FLAG.INDOOR, FLAG.TERRAIN, FLAG.TERRAIN],
		links: new Uint8Array(32).fill(255),
	};
	t.links[0] = 0;
	t.links[16] = 0;
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-test-'));
	try {
		fs.writeFileSync(path.join(dir, '1_32_32'), encode(t));
		assert.deepEqual(
			step(
				'local path = ' +
					luaLiteral(dir) +
					'\n' +
					`
			local p = {x=-25/24,y=-25/24,z=-3.5192}
			local walk = assert(stub.worldGround(path,1,p))
			local z,_,inside = walk(p.x,-2.25)
			emit({z,inside})
			assert(walk(p.x,-3.50))
			local above,why = walk(p.x,-4.40)
			emit({not above,why})
			local wrong,reason = stub.worldGround(path,1,{x=p.x,y=p.y,z=18})
			emit({not wrong,reason})
			local missing,where = stub.worldGround(path,0,p)
			emit({not missing,where})
		`,
			),
			[
				[-3, true],
				[true, 'no link'],
				[true, 'missing start'],
				[true, 'outside sample'],
			],
		);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('a corner uses the actual crossing order, with an explicit diagonal only on a tie', () => {
	assert.deepEqual(
		step(`
		local function s(e,se,s)
			return {links=string.char(e,se,s,255,255,255,255,255)}
		end
		local east,corner = s(255,255,0),s(255,255,255)
		local function col(i,j)
			if i==1 and j==0 then return {east} end
			if i==1 and j==1 then return {corner} end
		end
		local function probe(origin,u,v)
			local dest,why=stub.worldSweep(col,origin,u,v,1.1,1.1)
			return dest==corner and "walk" or why
		end
		local start = s(0,255,255)
		emit({probe(start,.9,.8), probe(start,.8,.9), probe(start,.9,.9),
			probe(s(255,0,255),.9,.9), probe(s(3*32,255,255),.9,.8)})
	`),
		[['walk', 'no link', 'no link', 'walk', 'jump']],
	);
});
