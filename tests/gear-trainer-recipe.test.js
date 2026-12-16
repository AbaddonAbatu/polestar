'use strict';
// #5145: a profession trainer's recipe tooltip is the recipe's spell (Forever's Blizzard_TrainerUI calls
// GameTooltip:SetTrainerService), so the gear upgrade line of the item it makes showed only once the recipe was
// bought. Hooks.TrainerLines reads that item (GetTrainerServiceItemLink) and Gear adds its upgrade line there too.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const ITEMS = `{
	[9001] = "1 20 15 2 4 3 str5 sta3 armor150",
	[9002] = "1 25 20 2 4 3 str10 sta4 armor170",
}`;

function hover(script) {
	return runAddon({
		stubs: ['stub_world.lua', 'stub_gear.lua'],
		before: `w = stub.world; g = stub.gear
			w.class, w.className, w.classID, w.level = "WARRIOR", "Warrior", 1, 30
			w.race, w.raceName, w.raceID, w.faction = "Troll", "Troll", 8, "Horde"
			-- Forever Leveling BiS scores the gear (Gear/FLB.lua).
			local scores = { [9001] = 80, [9002] = 100 }
			local function idOf(item) return type(item) == "number" and item or tonumber(tostring(item):match("item:(%d+)")) end
			ForeverLevelingBiS_API = {
				version = 2,
				OnChanged = function() end,
				ScoreItem = function(item) return scores[idOf(item)] end,
				GetGain = function(item) if idOf(item) == 9002 then return 20 end end,
			}
			-- The trainer's rows: a rank (a spell, no item), then a recipe.
			trainer = { { name = "Journeyman Blacksmith" }, { name = "Steel Helm", item = "item:9002" } }
			function GetTrainerServiceItemLink(i) return trainer[i] and trainer[i].item end
			-- A Spell tooltip: its lines, and no Item post-calls (TooltipDataHandler.lua).
			function GameTooltip:SetTrainerService(i)
				self.item = nil
				self.lines = { trainer[i].name }
				self.colors = {}
			end`,
		addons: [{ name: 'Polestar', files: ['Core/Core.xml', 'Theme/Theme.xml', 'Gear/Gear.xml'] }],
		login: true,
		script: `G = Polestar.Gear
			Polestar.ItemDB.Register({ schema = 1, build = "test" }, ${ITEMS})
			g.equip(1, "item:9001")
			local function show(i) GameTooltip:SetTrainerService(i) return GameTooltip.lines end
			${script}`,
	}).emitted;
}

test('a trainer recipe shows the upgrade line of the item it makes (#5145)', () => {
	const [rank, recipe, again, bagItem] = hover(`emit(show(1)); emit(show(2)); emit(show(2)); emit(g.showTooltip(GameTooltip, "item:9002"))`);
	assert.deepEqual(Object.values(rank), ['Journeyman Blacksmith'], 'a rank makes no item: no line');
	const lines = Object.values(recipe);
	assert.equal(lines[0], 'Steel Helm');
	assert.equal(lines[1], Object.values(bagItem)[0], 'the same line the item shows in the bags');
	assert.match(lines[1], /^Polestar \| .*upgrade/);
	assert.deepEqual(Object.values(again), lines, 'hovering again adds it once');
});

test('no upgrade line on a recipe while Polestar is hidden or the gear tooltip is off', () => {
	const [hidden, off] = hover(`Polestar.SetHidden(true); emit(show(2)); Polestar.SetHidden(false)
		Polestar.Set("gear.tooltip", false); emit(show(2))`);
	assert.deepEqual(Object.values(hidden), ['Steel Helm']);
	assert.deepEqual(Object.values(off), ['Steel Helm']);
});
