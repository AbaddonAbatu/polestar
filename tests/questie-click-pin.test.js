'use strict';
// A click on a quest in Questie's tracker sends it to Polestar (UI/QuestieClick.lua, setting
// routePlan.questieClick: off, left, ctrl, alt). A guide with a step for the quest goes to that step
// (Engine.Goto, the step list's click); otherwise Free mode turns on and pins it. Questie is a stand-in:
// QuestieLoader and a TrackerLinePool of Buttons that behave as Questie 12.20.0's rows do: every redraw
// sets a row's click again (line:SetOnClick -> SetScript, which drops the HookScript hooks on that script),
// and a row is handed out by GetNextLine as the real pool does. The Codex is tests/fixtures/codex/free-mode.json.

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

// `setting` is the saved routePlan.questieClick (nil: never touched); `questie` false leaves Questie out.
function run(script, { setting, questie = true } = {}) {
	const saved = setting ? `PolestarDB = { schema = 1, settings = { routePlan = { questieClick = ${JSON.stringify(setting)} } } }` : 'PolestarDB = { schema = 1, settings = {} }';
	return runAddon({
		stubs: ['stub_world.lua'],
		before: `${pack.stubLua}
local w = stub.world
${maps}
w.level, w.race, w.raceName, w.faction = 20, "Human", "Human", "Alliance"
w.class, w.className = "WARRIOR", "Warrior"
w.moveTo(9001, 50, 50)
${questie ? `
-- Questie's pool: three rows, handed out by GetNextLine. A row is as TrackerLine.New makes it: SetOnClick sets
-- its OnClick to Questie's handler by mode, and SetScript, as in the client, drops the hooks on that script.
local pool, questieClicks = { rows = {}, at = 0 }, {}
local function newRow(name, i)
	local row = CreateFrame("Button", name, UIParent)
	local setScript = row.SetScript
	function row:SetScript(script, fn) self.hooks[script] = nil; return setScript(self, script, fn) end
	function row:SetOnClick(mode)
		self.onClickMode = mode
		if mode == "quest" or mode == "achieve" or mode == "recipe" then
			self:SetScript("OnClick", function() questieClicks[#questieClicks + 1] = i end)
		end
	end
	return row
end
for i = 1, 3 do pool.rows[i] = newRow("QuestieRow" .. i, i) end
function pool.GetNextLine() pool.at = pool.at % #pool.rows + 1; return pool.rows[pool.at] end
function pool.GetCurrentLine() return pool.rows[pool.at] end
function pool.GetLine(i) return pool.rows[i] end
QuestieLoader = { ImportModule = function(_, name) if name == "TrackerLinePool" then return pool end end }
-- The tracker draws a row as LineBuilder does (_SetTarget): its click is set again, then its target.
-- kind: "title" (a quest's title row), "objective" (an objective row of a quest), "achieve" (an achievement's
-- objective row: its target has an id of its own), "zone" (a header: no target).
local function redraw(row, id, kind)
	kind = kind or "title"
	if kind == "zone" then row.mode, row.Quest = "zone", nil; return end
	row.mode = kind == "title" and "quest" or "objective"
	row:SetOnClick(kind == "achieve" and "achieve" or "quest")
	row.Quest = { Id = id }
end
` : ''}`,
		addons: [{ name: 'Polestar', files: ['Core/Core.xml', 'Theme/Theme.xml', 'Lookup/Lookup.xml', 'UI/QuestieClick.lua'] }],
		saved: { Polestar: saved },
		login: true,
		script: `local E, F, w = Polestar.Engine, Polestar.Free, stub.world
local TITLE = { [7001] = "Gnoll Trouble", [7002] = "Boar Hunt", [7003] = "Lurkers in the Marsh" }
w.accept(7001, { { text = "Ridge Gnoll slain: 0/5", required = 5 } }, TITLE[7001])
w.accept(7002, { { text = "Boar Tusk: 0/4", required = 4, type = "item" } }, TITLE[7002])
w.accept(7003, { { text = "Marsh Lurker slain: 0/6", required = 6 } }, TITLE[7003])
stub.advance(1)
-- A guide with steps for 7001 and 7002, open in a tab (not Free mode's).
local function openGuide(steps)
	Polestar.RegisterPack({ addon = "Polestar_Test", id = "test", format = 1, title = "Test", author = "Test", version = "1", license = "MIT" })
	Polestar.RegisterGuide({ id = "test/a", pack = "test", title = "A", category = "Leveling", minLevel = 1, maxLevel = 30, steps = steps })
	E.OpenTab("test/a", true)
	stub.advance(1)
end
local function steps() return {
	{ goals = { { t = "note", text = "Start" } } },
	{ goals = { { t = "turnin", quest = 7001, title = "Gnoll Trouble" } } },
	{ goals = { { t = "note", text = "Walk" } } },
	{ goals = { { t = "turnin", quest = 7002, title = "Boar Hunt" } } },
} end
local function click(row, id, button, keys, kind)
	if id then redraw(row, id, kind) end
	stub.keys.ctrl, stub.keys.alt, stub.keys.shift = keys and keys.ctrl, keys and keys.alt, keys and keys.shift
	row:Click(button or "LeftButton")
	stub.keys.ctrl, stub.keys.alt, stub.keys.shift = nil, nil, nil
end
local function pinned() return F.Pinned() end
local function chat() local out = {} for _, m in ipairs(stub.messages) do if m:find("place that quest") then out[#out + 1] = m end end return out end
${script}`,
	}).emitted;
}

test('with the setting off a click does nothing, and no row is hooked', () => {
	const [o] = run(`
local row = pool.rows[1]
click(row, 7003, "LeftButton")
click(row, 7003, "LeftButton", { ctrl = true })
emit({ hooks = row.hooks.OnClick and #row.hooks.OnClick or 0, free = F.IsOn(), pinned = pinned() or false, chat = #chat(), questie = #questieClicks })`);
	assert.equal(o.hooks, 0, 'nothing hooked while Off');
	assert.equal(o.free, false);
	assert.equal(o.pinned, false);
	assert.equal(o.chat, 0);
	assert.equal(o.questie, 2, 'Questie\'s own click ran');
});

test('with Questie not loaded the setting does nothing and nothing fails', () => {
	const [o] = run(`
Polestar.Set("routePlan.questieClick", "ctrl")
stub.fire("ADDON_LOADED", "Questie")
emit({ ok = true, free = F.IsOn() })`, { questie: false });
	assert.equal(o.ok, true);
	assert.equal(o.free, false);
});

test('a matching click pins the quest in Free mode, and turns Free mode on', () => {
	const [o] = run(`
local row = pool.rows[1]
click(row, 7003, "LeftButton", { ctrl = true })
stub.advance(1)
emit({ free = F.IsOn(), pinned = pinned(), questie = #questieClicks, hooks = #row.hooks.OnClick, own = row.scripts.OnClick ~= nil })`, { setting: 'ctrl' });
	assert.equal(o.free, true, 'Free mode is on');
	assert.equal(o.pinned, 7003);
	assert.equal(o.questie, 1, 'Questie\'s own handler still ran');
	assert.equal(o.own, true, 'Questie\'s handler is still the row\'s script');
	assert.equal(o.hooks, 1);
});

test('a click on Free mode already on pins and never turns it off', () => {
	const [o] = run(`
assert(F.Start())
stub.advance(1)
local row = pool.rows[2]
click(row, 7002, "LeftButton", { alt = true })
stub.advance(1)
click(row, 7003, "LeftButton", { alt = true })
stub.advance(1)
emit({ free = F.IsOn(), pinned = pinned() })`, { setting: 'alt' });
	assert.equal(o.free, true);
	assert.equal(o.pinned, 7003);
});

test('a matching click with a guide that has the quest goes to its step', () => {
	const [o] = run(`
openGuide(steps())
local before = E.GetStepIndex()
click(pool.rows[1], 7002, "LeftButton")
stub.advance(1)
emit({ before = before, step = E.GetStepIndex(), guide = E.GetGuide().id, free = F.IsOn(), pinned = pinned() or false })`, { setting: 'left' });
	assert.ok(o.before < 4, 'the guide was not at the quest\'s step yet');
	assert.equal(o.step, 4, 'the turn-in step of the quest');
	assert.equal(o.guide, 'test/a');
	assert.equal(o.free, false, 'Free mode stays off');
	assert.equal(o.pinned, false);
});

test('a step the route already passes is not the one jumped to', () => {
	const [o] = run(`
openGuide({
	{ goals = { { t = "note", text = "Start" } } },
	{ goals = { { t = "turnin", quest = 7001, title = "Gnoll Trouble" } } },
	{ goals = { { t = "accept", quest = 7002, title = "Boar Hunt" } } },
	{ goals = { { t = "turnin", quest = 7002, title = "Boar Hunt" } } },
})
click(pool.rows[1], 7002, "LeftButton")
stub.advance(1)
emit({ step = E.GetStepIndex() })`, { setting: 'left' });
	assert.equal(o.step, 4, 'its pick-up is done (it is in the log): its turn-in is the step');
});

test('a quest whose only step is behind the step in view falls back to Free mode', () => {
	const [o] = run(`
openGuide(steps())
E.Goto(3)
stub.advance(1)
click(pool.rows[1], 7001, "LeftButton")
stub.advance(1)
emit({ free = F.IsOn(), pinned = pinned() })`, { setting: 'left' });
	assert.equal(o.free, true);
	assert.equal(o.pinned, 7001);
});

test('a matching click with a guide lacking the quest falls back to Free mode', () => {
	const [o] = run(`
openGuide(steps())
click(pool.rows[1], 7003, "LeftButton")
stub.advance(1)
emit({ free = F.IsOn(), pinned = pinned() })`, { setting: 'left' });
	assert.equal(o.free, true);
	assert.equal(o.pinned, 7003);
});

test('a click that does not match the setting does nothing in Polestar', () => {
	const [o] = run(`
local row = pool.rows[1]
click(row, 7003, "LeftButton", { shift = true })            -- left wants no modifier
click(row, 7003, "LeftButton", { ctrl = true })
click(row, 7003, "RightButton")
click(row, 7003, "LeftButton", { alt = true })
emit({ free = F.IsOn(), pinned = pinned() or false, chat = #chat(), questie = #questieClicks })`, { setting: 'left' });
	assert.equal(o.free, false);
	assert.equal(o.pinned, false);
	assert.equal(o.chat, 0);
	assert.equal(o.questie, 4, 'Questie\'s own handler ran for every click');
	const [c] = run(`
local row = pool.rows[1]
click(row, 7003, "LeftButton")                              -- ctrl wants ctrl
click(row, 7003, "LeftButton", { ctrl = true, alt = true })
click(row, 7003, "LeftButton", { ctrl = true, shift = true })
click(row, 7003, "RightButton", { ctrl = true })
emit({ free = F.IsOn(), pinned = pinned() or false })`, { setting: 'ctrl' });
	assert.equal(c.free, false);
	assert.equal(c.pinned, false);
});

test('an objective row of a quest sends the quest', () => {
	const [o] = run(`
click(pool.rows[1], 7003, "LeftButton", nil, "objective")
stub.advance(1)
emit({ free = F.IsOn(), pinned = pinned() })`, { setting: 'left' });
	assert.equal(o.free, true);
	assert.equal(o.pinned, 7003);
});

test('an achievement\'s row and a zone header do nothing', () => {
	const [o] = run(`
local row = pool.rows[1]
click(row, 7003, "LeftButton", nil, "achieve")
click(row, 7003, "LeftButton", nil, "title")  -- a quest again: the hook must still be there
local after = pinned()
F.Pin(7003, false)
click(row, 7003, "LeftButton", nil, "achieve")
redraw(row, nil, "zone")
click(row, nil, "LeftButton")
emit({ after = after, free = F.IsOn(), pinned = pinned() or false })`, { setting: 'left' });
	assert.equal(o.after, 7003, 'a quest row on the same row still sends');
	assert.equal(o.pinned, false, 'an achievement row and a header send nothing');
});

test('a click after the tracker redraws a row still sends the quest', () => {
	const [o] = run(`
local row = pool.rows[1]
for _ = 1, 3 do redraw(row, 7002, "title") end
stub.fire("QUEST_LOG_UPDATE")
stub.keys.ctrl = nil
row:Click("LeftButton")
stub.advance(1)
emit({ free = F.IsOn(), pinned = pinned(), questie = #questieClicks })`, { setting: 'left' });
	assert.equal(o.free, true);
	assert.equal(o.pinned, 7002);
	assert.equal(o.questie, 1, 'Questie\'s own click ran once');
});

test('one click is one send, however many times the row was redrawn', () => {
	const [o] = run(`
local row = pool.rows[1]
for _ = 1, 25 do redraw(row, 99999, "title"); pool.GetNextLine(); pool.at = 0 end
row:Click("LeftButton")
emit({ chat = #chat(), hooks = #row.hooks.OnClick, questie = #questieClicks })`, { setting: 'left' });
	assert.equal(o.chat, 1, 'one send, one line');
	assert.equal(o.hooks, 1);
	assert.equal(o.questie, 1);
});

test('a quest Polestar cannot place gets one chat line and no error', () => {
	const [o] = run(`
click(pool.rows[1], 99999, "LeftButton")
stub.advance(1)
emit({ chat = chat(), free = F.IsOn(), pinned = pinned() or false })`, { setting: 'left' });
	assert.equal(o.chat.length, 1);
	assert.equal(o.free, false);
	assert.equal(o.pinned, false);
});

test('a row is hooked once, however often it is handed out or the setting is touched', () => {
	const [o] = run(`
for _ = 1, 7 do Polestar.Engine.GetGuide() pool.GetNextLine() end
Polestar.Set("routePlan.questieClick", "alt")
Polestar.Set("routePlan.questieClick", "left")
stub.fire("ADDON_LOADED", "Questie")
local counts = {}
for i, row in ipairs(pool.rows) do counts[i] = row.hooks.OnClick and #row.hooks.OnClick or 0 end
click(pool.rows[2], 7003, "LeftButton")
stub.advance(1)
emit({ counts = counts, pinned = pinned() })`, { setting: 'left' });
	assert.deepEqual(o.counts, [1, 1, 1]);
	assert.equal(o.pinned, 7003, 'one click, one pin');
});

test('a row made after the setting is turned on is hooked when Questie hands it out', () => {
	const [o] = run(`
local late = newRow("QuestieLate", 4)
pool.rows[#pool.rows + 1] = late
pool.at = #pool.rows - 1
pool.GetNextLine()
click(late, 7003, "LeftButton")
stub.advance(1)
emit({ hooks = #late.hooks.OnClick, pinned = pinned() })`, { setting: 'left' });
	assert.equal(o.hooks, 1);
	assert.equal(o.pinned, 7003);
});

test('in combat a step jump and a pin in Free mode work, and Free mode waits for the combat to end', () => {
	const [jump] = run(`
openGuide(steps())
stub.inCombat = true
click(pool.rows[1], 7002, "LeftButton")
emit({ step = E.GetStepIndex() })`, { setting: 'left' });
	assert.equal(jump.step, 4);
	const [pin] = run(`
assert(F.Start())
stub.advance(1)
stub.inCombat = true
click(pool.rows[1], 7003, "LeftButton")
emit({ pinned = pinned() })`, { setting: 'left' });
	assert.equal(pin.pinned, 7003);
	const [wait] = run(`
stub.inCombat = true
click(pool.rows[1], 7003, "LeftButton")
local said = false
for _, m in ipairs(stub.messages) do if m:find("after combat") then said = true end end
emit({ free = F.IsOn(), said = said, chat = #chat() })`, { setting: 'left' });
	assert.equal(wait.free, false, 'Free mode starts after combat');
	assert.equal(wait.said, true, 'Free mode says why');
	assert.equal(wait.chat, 0);
});
