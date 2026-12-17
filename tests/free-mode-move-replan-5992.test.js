'use strict';
// Free mode: moving far across the same map without finishing a quest or crossing a zone border replans from the
// player's new position instead of staying on a plan built hundreds of yards away (#5992).

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runAddon } = require('./helpers/lua');
const { writeCodexPack } = require('./helpers/codex');

const codex = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'codex', 'free-mode.json'), 'utf8'));
const pack = writeCodexPack(codex);
after(() => pack.cleanup());

const maps = Object.entries(codex.frames)
	.map(([id, f]) => `w.addMap(${id}, { name = ${JSON.stringify(codex.zones[id].name)}, c = ${f.c}, left = ${f.left}, right = ${f.right}, top = ${f.top}, bottom = ${f.bottom} })`)
	.join('\n');

test('walking across the same zone replans Nearest mode onto a nearby quest (#5992)', () => {
	const [before, moved, stopped] = runAddon({
		stubs: ['stub_world.lua'],
		before: `${pack.stubLua}
local w = stub.world
${maps}
w.level, w.race, w.raceName, w.faction = 20, "Human", "Human", "Alliance"
w.class, w.className = "WARRIOR", "Warrior"
w.moveTo(9001, 50, 52)`,
		addons: [{ name: 'Polestar', files: ['Core/Core.xml', 'Theme/Theme.xml', 'Lookup/Lookup.xml'] }],
		login: true,
		script: `local E, F, w = Polestar.Engine, Polestar.Free, stub.world
Polestar.Set("free.pick", "near")
w.accept(7001, { { text = "Ridge Gnoll slain: 5/5", required = 5, fulfilled = 5 } }, "Gnoll Trouble")
w.progress(7001, 1, 5)
w.accept(7003, { { text = "Marsh Lurker slain: 0/6", required = 6 } }, "Lurkers in the Marsh")
stub.advance(1)
assert(F.Start())
stub.advance(1)
emit({ first = E.GetStepView(1).title, live = E.GetStepView(E.GetStepIndex()).title })

-- Walk ~1,000 yd across the same map to the marsh lurkers and kill 5 of 6 without calling F.Plan().
w.moveTo(9001, 16, 16)
w.progress(7003, 1, 5)
stub.advance(3)
emit({ first = E.GetStepView(1).title, live = E.GetStepView(E.GetStepIndex()).title })

-- Closing Free mode stops the movement watcher cleanly.
local plans = 0
local build = F.Build
F.Build = function(...) plans = plans + 1; return build(...) end
F.Stop()
w.moveTo(9001, 50, 52)
stub.advance(5)
emit({ plans = plans, on = F.IsOn() })`,
	}).emitted;
	assert.equal(before.first, 'Gnoll Trouble');
	assert.equal(before.live, 'Gnoll Trouble');
	assert.equal(moved.first, 'Lurkers in the Marsh');
	assert.equal(moved.live, 'Lurkers in the Marsh');
	assert.equal(stopped.plans, 0);
	assert.equal(stopped.on, false);
});
