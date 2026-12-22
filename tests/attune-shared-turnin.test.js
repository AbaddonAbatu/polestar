'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');
const { localPacks } = require('./helpers/profile');

const packs = localPacks();
const skip = !packs.present.includes('Polestar_Codex') && 'the Codex is not built (forge data codex)';

test('the Horde Drakefire guide collects all three skulls before returning to Emberstrife (#5800)', { skip }, () => {
	const [rows, ready, partial] = runAddon({
		stubs: ['stub_world.lua', ...packs.stubs],
		before: packs.before,
		addons: ['Polestar'],
		login: true,
		script: `
local w = stub.world
w.level, w.race, w.raceName, w.faction = 60, "Tauren", "Tauren", "Horde"
w.class, w.className = "HUNTER", "Hunter"
Polestar.Dungeons.Load()
local function route()
	local guide = assert(Polestar.Dungeons.AttuneGuide("onyxias-lair", "drakefire-h"))
	local rows = {}
	for _, step in ipairs(guide.steps) do
		local row = {}
		for _, g in ipairs(step.goals) do
			if g.quest and g.quest >= 6582 and g.quest <= 6585 then
				row[#row + 1] = g.t .. g.quest
			end
		end
		if #row > 0 then rows[#rows + 1] = row end
	end
	emit(rows)
end
route()
local isReady = Polestar.Compat.IsQuestReadyForTurnIn
Polestar.Compat.IsQuestReadyForTurnIn = function(id) return id == 6582 or isReady(id) end
route()
Polestar.Compat.IsQuestReadyForTurnIn = isReady
local done = Polestar.Compat.IsQuestCompleted
Polestar.Compat.IsQuestCompleted = function(id) return id == 6582 or done(id) end
route()
`,
	}).emitted;
	const next = ['accept6585', 'collect6585', 'turnin6585'];
	assert.deepEqual(rows, [
		['accept6582', 'accept6583', 'accept6584'],
		['collect6582'], ['collect6583'], ['collect6584'],
		['turnin6582', 'turnin6583', 'turnin6584'], next,
	]);
	assert.deepEqual(ready, rows, 'one ready skull must not trigger an early return');
	assert.deepEqual(partial, [
		['accept6583', 'accept6584'], ['collect6583'], ['collect6584'],
		['turnin6583', 'turnin6584'], next,
	]);
});
