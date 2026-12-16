'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runAddon } = require('./helpers/lua');

const join = fs.readFileSync(path.join(__dirname, '../addon/Polestar_Nav/Routing/LiftWalk.lua'), 'utf8');

// Each deck has its own short path to the shaft. Check that the joins to
// the old line preserve its direction and the identity of the boarding pair.
function run(script) {
	return runAddon({
		addons: [],
		script: `
		local G = {
			unpackField = function(d,k,i) return d.packed[k][i] end,
			tick = function() end,
		}
		local function loadModule(...)
			${join}
		end
		loadModule("Polestar_Nav", {PathGrid=G})
		local pitch,root = 25/12, 1512
		local function pt(n,w,z)
			return {map=1,x=(n+.5)*pitch,y=(w+.5)*pitch,z=z}
		end
		local function deck(z,partner)
			return {wx=pitch/2,wy=pitch/2,z=z,pair=partner,kind="lift"}
		end
		local bottom,top = deck(10,2),deck(80,1)
		PolestarNavChokepoints = {[1]={bottom,top}}
		local pages = {}
		local st = {map=1,D={packed={liftWalk=pages}}}
		local function row(n,w,z,nextN,nextW,guard,mask)
			local turn = root + nextN*55 + nextW + (guard or 0)*4096
			local h = 32768 + z*64
			return root+n*55+w, string.char(h%256,math.floor(h/256),turn%256,math.floor(turn/256),mask or 0)
		end
		local function page(i,write)
			local cells = {}
			local function put(k,data) cells[k] = data end
			put(row(0,0,i==1 and 10 or 80,0,0))
			write(put)
			local data = {}
			for j=0,3024 do data[j+1] = cells[j] or string.rep(string.char(0),5) end
			pages[i]=table.concat(data)
		end
		page(1,function(put)
			put(row(4,0,10,2,1))
			put(row(2,1,11,0,0))
		end)
		page(2,function(put)
			put(row(0,5,80,0,1))
			put(row(0,1,80,0,0))
		end)
		local line = {pt(4,0,10),pt(0,0,10),pt(0,0,80),pt(0,5,80),wet=0}
		line[3].boarding, line[3].rideFrom = bottom,line[2]
		${script}
		`,
	}).emitted;
}

test('the checked corners lead onto the deck and away from the paired landing', () => {
	assert.deepEqual(run(`
		local out,miss=G.liftLine(st,line)
		assert(not miss and out[4].rideFrom==out[3] and out[4].boarding==bottom)
		assert(out[2].x==pt(2,1).x and out[5].y==pt(0,1).y)
		for _,p in ipairs(out) do assert(p.covered and p.detail) end
		emit({#out,out[2].z,out[3].z,out[4].z,out.wet})
		local reverse={line[4],pt(0,0,80),pt(0,0,10),line[1]}
		reverse[3].boarding,reverse[3].rideFrom=top,reverse[2]
		local back=G.liftLine(st,reverse)
		for i,p in ipairs(out) do
			local q=back[#out+1-i]
			assert(p.x==q.x and p.y==q.y and p.z==q.z)
		end
		emit(back[4].boarding==top and back[4].rideFrom==back[3])
	`), [[6, 11, 10, 80, 0], true]);
});

test('missing or invalid pages and loops leave the whole original ride alone', () => {
	assert.deepEqual(run(`
		local good=pages[1]
		local function refused()
			local out,miss=G.liftLine(st,line)
			assert(out==nil and miss==bottom)
			assert(#line==4 and line[3].rideFrom==line[2])
		end
		pages[1]=nil; refused()
		pages[1]=good:sub(1,-2); refused()
		page(1,function(put) put(row(4,0,10,4,0)) end); refused()
		pages[1]=good
		top.z=81; refused()
		top.z=80
		line[1].z=nil; refused()
		emit(true)
	`), [true]);
});

test('a nearby ceiling narrows the allowed height of a join', () => {
	assert.deepEqual(run(`
		page(1,function(put) put(row(4,0,10,0,0,1)) end)
		line[1].z=10.009
		emit(G.liftLine(st,line)~=nil)
		line[1].z=10.02
		emit(G.liftLine(st,line)==nil)
	`), [true, true]);
});

test('one connection cannot replace the boarding point of a following ride', () => {
	assert.deepEqual(run(`
		local a,b=deck(80,4),deck(10,3)
		a.wy,b.wy=line[4].y,line[4].y
		local list=PolestarNavChokepoints[1]
		list[3],list[4]=a,b
		line[5],line[6]=pt(0,5,10),pt(4,5,10)
		line[5].boarding,line[5].rideFrom=a,line[4]
		local out=G.liftLine(st,line) or line
		local count=0
		for i,p in ipairs(out) do
			if p.boarding then
				assert(p.rideFrom==out[i-1])
				count=count+1
			end
		end
		emit(count)
	`), [2]);
});

test('a trip starting or ending on the platform never calls for a different lift', () => {
	assert.deepEqual(run(`
		for _,part in ipairs({{line[2],line[3],line[4]}, {line[1],line[2],line[3]}}) do
			local out,miss=G.liftLine(st,part)
			emit(miss==nil)
			if out then
				assert(out[1]==part[1] or out[#out]==part[#part])
			end
		end
	`), [true, true]);
});

test('a long approach can attach on the original segment without dropping the outer point', () => {
	assert.deepEqual(run(`
		line[1]=pt(33,0,10)
		page(1,function(put) put(row(19,0,10,0,0)) end)
		local out=assert(G.liftLine(st,line))
		emit({out[1]==line[1],out[2].x-bottom.wx,out[2].y==bottom.wy})
	`), [[true, 40, true]]);
});

test('a ride with an unknown or mismatched landing height cannot attach to a ramp', () => {
	assert.deepEqual(run(`
		line[2].z = 80
		local wrong = G.liftLine(st,line)
		line[2].z, line[3].z = 10, nil
		local unknown = G.liftLine(st,line)
		line[4] = pt(0,24,80)
		local distant = G.liftLine(st,line)
		emit({not wrong, not unknown, not distant})
	`), [[true, true, true]]);
});

test('a short cut to a nearer turn cannot jump across a missing link in the approach', () => {
	assert.deepEqual(run(`
		table.insert(line,1,pt(5,0,10))
		line[1].z=12
		local out,miss=G.liftLine(st,line)
		emit(out==nil and miss==bottom)
	`), [true]);
});
