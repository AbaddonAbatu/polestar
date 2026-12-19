'use strict';
// The quest item button's pick from the bags (QoL/Buttons.lua ChooseQuestItem, bagQuestItem): it looks for the
// items the open quests' records hand over first and reads only the slots' ids (Client.SlotID), so a step with
// open quests but nothing to use walks no bags. The pick must stay what it was: the test holds a copy of the old
// picker and compares it with the real one over many bags and quests, counting the client reads of each.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const FILES = { name: 'Polestar', files: ['Core/Init.lua', 'Core/Compat.lua', 'Theme/Theme.xml', 'QoL/QoL.xml'] };

// A quest database holding records, answering HandsOver and Asks as Quests/QuestDB.lua does (the same code),
// and the old picker (ChooseQuestItem and bagQuestItem as they were: every slot's info table, a spell lookup for
// every item) over the same client calls. `reads` counts the bag reads of one pick.
const SETUP = `
local q, P, B = stub.qol, Polestar, Polestar.QoL.Buttons
local Client, C = P.QoL.Client, P.Compat
local recs = {}
local F = { ITEMS = 19, OBJ = 12 }
local function Each(v)
	if type(v) == "table" then return function(t, i) i = i + 1; if t[i] ~= nil then return i, t[i] end end, v, 0 end
	if v == nil then return function(t, i) if t[i + 1] ~= nil then return i + 1, t[i + 1] end end, {}, 0 end
	return function(v, i) if i == 0 then return 1, v end end, v, 0
end
local QDB
QDB = {
	F = F, Each = Each,
	IsLoaded = function() return true end,
	QuestRecord = function(id) return recs[id] end,
	HandsOver = function(questID, itemID)
		local r = recs[questID]
		local v = r and r[F.ITEMS]
		if v == itemID then return true end
		if type(v) == "table" then for i = 1, #v do if v[i] == itemID then return true end end end
		return false
	end,
	Asks = function(questID, itemID)
		local r = recs[questID]
		local obj = r and r[F.OBJ]
		if obj then for i = 1, #obj, 3 do if obj[i] == 2 and obj[i + 1] == itemID then return true end end end
		return false
	end,
}
P.QuestDB = QDB
P.Engine.GetWhileHere = nil
q.ready = {}
C_QuestLog.ReadyForTurnIn = function(id) return q.ready[id] end

local reads = { info = 0, id = 0, spell = 0 }
do
	local info, id, spell = C_Container.GetContainerItemInfo, C_Container.GetContainerItemID, C_Item.GetItemSpell
	C_Container.GetContainerItemInfo = function(...) reads.info = reads.info + 1; return info(...) end
	C_Container.GetContainerItemID = function(bag, slot)
		reads.id = reads.id + 1
		local s = q.bags[bag] and q.bags[bag].slots[slot]
		return s and s.itemID
	end
	C_Item.GetItemSpell = function(...) reads.spell = reads.spell + 1; return spell(...) end
end
local function reset() reads.info, reads.id, reads.spell = 0, 0, 0 end

-- The picker before the change.
local function logItem(questID)
	local index = C_QuestLog.GetLogIndexForQuestID(questID)
	if not index then return nil end
	return Client.ItemIDFromLink((GetQuestLogSpecialItemInfo(index)))
end
local function offerable(questID, id)
	if not (id and Client.ItemCount(id) > 0 and Client.ItemSpell(id)) then return false end
	if C.IsQuestReadyForTurnIn(questID) then return false end
	if questID and QDB.Asks(questID, id) then return false end
	return true
end
local oldOpen, oldCount = {}, 0
local function oldBagQuestItem()
	if oldCount == 0 then return nil end
	for bag = 0, Client.NumBags() do
		for slot = 1, Client.NumSlots(bag) do
			local info = Client.SlotInfo(bag, slot)
			local id = info and info.itemID
			if id and Client.ItemSpell(id) then
				for i = 1, oldCount do
					if QDB.HandsOver(oldOpen[i], id) and offerable(oldOpen[i], id) then return id end
				end
			end
		end
	end
	return nil
end
local function oldChoose(view, raw)
	local goals = view.goals or {}
	local starter
	for g = 1, #goals do
		local gv = goals[g]
		if P.QoL.Open(gv) and (gv.t == "use" or gv.t == "accept") then
			local item = gv.item or (raw and raw[g] and raw[g].item)
			if item and Client.ItemCount(item) > 0 then
				if gv.t == "use" then return item end
				starter = starter or item
			end
		end
	end
	if starter then return starter end
	oldCount = 0
	for g = 1, #goals do
		local gv = goals[g]
		if gv.quest and P.QoL.Open(gv) and gv.t ~= "accept" then
			oldCount = oldCount + 1
			oldOpen[oldCount] = gv.quest
			local item = logItem(gv.quest)
			if offerable(gv.quest, item) then return item end
		end
	end
	return oldBagQuestItem()
end

local function clearBags()
	for bag = 0, 5 do q.bags[bag].slots = {} end
	q.bags[1].size = 16
end
`;

function run(body) {
	return runAddon({
		stubs: ['stub_qol.lua'],
		addons: [FILES],
		login: true,
		script: `${SETUP}\n${body}`,
	}).emitted;
}

test('the pick is what it was over many bags, quests and priorities; the bag reads drop', () => {
	const [out] = run(`
local seed = 12345
local function rnd(n) seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n + 1 end
local cases, same, diff = 0, 0, {}
local total = { newInfo = 0, newId = 0, newSpell = 0, oldInfo = 0, oldId = 0, oldSpell = 0 }
local picked = {}
for case = 1, 400 do
	clearBags()
	for k in pairs(recs) do recs[k] = nil end
	for k in pairs(q.specialItems) do q.specialItems[k] = nil end
	q.log, q.ready = {}, {}
	-- Items 1-14: about half with a use spell; some bags with gaps and several stacks of one item.
	for id = 1, 14 do q.items[id] = { name = "Item" .. id, quality = 1, spell = (rnd(2) == 1) and (900 + id) or nil } end
	local slots = 4 + rnd(12)
	for s = 1, slots do
		if rnd(3) > 1 then q.addItem(rnd(2) - 1, s, rnd(14), rnd(5)) end
	end
	-- Up to four quests, each handing over nothing, one item or a list; some ask for an item, some are ready.
	local goals, raw = {}, {}
	local nq = rnd(5) - 1
	for i = 1, nq do
		local qid = 100 + i
		local kind = rnd(4)
		local items = kind == 1 and nil or (kind == 2 and rnd(14) or { rnd(14), rnd(14), rnd(14) })
		recs[qid] = { [F.ITEMS] = items }
		if rnd(4) == 1 then recs[qid][F.OBJ] = { 2, rnd(14), 1 } end
		if rnd(6) == 1 then recs[qid] = nil end
		if rnd(3) == 1 then q.log[qid] = true end
		if rnd(5) == 1 then q.ready[qid] = true end
		if rnd(8) == 1 then q.specialItems[qid] = rnd(14) end
		local t = ({ "kill", "collect", "turnin", "accept", "use" })[rnd(5)]
		local status = ({ "active", "pending", "done", "active" })[rnd(4)]
		goals[#goals + 1] = { t = t, quest = qid, status = status, item = (t == "use" and rnd(2) == 1) and rnd(14) or nil }
	end
	local view = { goals = goals }
	reset()
	local new = B.ChooseQuestItem(view, raw)
	local nI, nD, nS = reads.info, reads.id, reads.spell
	reset()
	local old = oldChoose(view, raw)
	local oI, oD, oS = reads.info, reads.id, reads.spell
	cases = cases + 1
	if new == old then same = same + 1 else diff[#diff + 1] = { case, new, old } end
	if old then picked[#picked + 1] = old end
	total.newInfo, total.newId, total.newSpell = total.newInfo + nI, total.newId + nD, total.newSpell + nS
	total.oldInfo, total.oldId, total.oldSpell = total.oldInfo + oI, total.oldId + oD, total.oldSpell + oS
end
emit({ cases = cases, same = same, diff = #diff, total = total, picked = #picked })`);
	assert.equal(out.cases, 400);
	assert.equal(out.diff, 0);
	assert.equal(out.same, 400);
	assert.ok(out.picked > 20, 'enough cases pick a bag item: ' + out.picked);
	// The new pick reads no info table and no more ids than the old read info tables, and fewer spells.
	assert.equal(out.total.newInfo, 0);
	assert.ok(out.total.oldInfo > 0);
	assert.ok(out.total.newId <= out.total.oldInfo, JSON.stringify(out.total));
	assert.ok(out.total.newSpell < out.total.oldSpell, JSON.stringify(out.total));
});

test('open quests that hand over nothing: no bag walk at all', () => {
	const [out] = run(`
for id = 1, 6 do q.items[id] = { name = "Item" .. id, spell = 900 + id } end
q.addItem(0, 1, 1); q.addItem(0, 2, 2); q.addItem(0, 5, 3); q.addItem(1, 1, 4)
recs[101] = { [F.ITEMS] = nil }
recs[102] = {}
-- 103 has no record at all.
local view = { goals = { { t = "kill", quest = 101, status = "active" }, { t = "collect", quest = 102, status = "active" }, { t = "kill", quest = 103, status = "pending" } } }
reset()
local new = B.ChooseQuestItem(view)
local n = { reads.info, reads.id, reads.spell }
reset()
local old = oldChoose(view)
emit({ new = new or false, old = old or false, n = n, o = { reads.info, reads.id, reads.spell } })`);
	assert.equal(out.new, false);
	assert.equal(out.old, false);
	assert.deepEqual(out.n, [0, 0, 0]);
	assert.ok(out.o[0] > 0 && out.o[2] > 0, JSON.stringify(out.o));
});

test('only an item a record hands over is looked at: the first in bag order that has a spell and is offerable', () => {
	const [out] = run(`
for id = 1, 8 do q.items[id] = { name = "Item" .. id, spell = id ~= 3 and 900 + id or nil } end
-- 7 is in a later bag than 5; 3 has no spell; 6 is asked for by the quest (not offered); 9 is not in any record.
q.bags[1].size = 16
q.addItem(0, 1, 1); q.addItem(0, 3, 3); q.addItem(0, 4, 6); q.addItem(1, 1, 7); q.addItem(0, 6, 5); q.addItem(0, 8, 8)
recs[101] = { [F.ITEMS] = { 3, 6, 7 }, [F.OBJ] = { 2, 6, 1 } }
recs[102] = { [F.ITEMS] = 5 }
local function pick(...)
	local view = { goals = { ... } }
	reset()
	local new = B.ChooseQuestItem(view)
	local n = { reads.info, reads.id, reads.spell }
	return new or false, oldChoose(view) or false, n
end
local a, ao, an = pick({ t = "kill", quest = 101, status = "active" }, { t = "kill", quest = 102, status = "active" })
-- Only 102's, then only 101's.
local b, bo, bn = pick({ t = "kill", quest = 102, status = "active" })
local c, co, cn = pick({ t = "kill", quest = 101, status = "active" })
-- 102 ready for turn-in: its item is not offered, 101's is.
q.log[102], q.ready[102] = true, true
local d, d0 = pick({ t = "kill", quest = 102, status = "active" })
local e, eo = pick({ t = "kill", quest = 102, status = "active" }, { t = "kill", quest = 101, status = "active" })
emit({ a = a, ao = ao, an = an, b = b, bo = bo, bn = bn, c = c, co = co, cn = cn, d = d, d0 = d0, e = e, eo = eo })`);
	// 5 sits in bag 0 slot 6, 7 in bag 1: bag 0 first.
	assert.equal(out.a, 5);
	assert.equal(out.ao, 5);
	assert.equal(out.b, 5);
	assert.equal(out.bo, 5);
	// 101 alone: 3 has no spell, 6 is asked for, 7 is left.
	assert.equal(out.c, 7);
	assert.equal(out.co, 7);
	// Ready for turn in: nothing from 102; both quests open: 7.
	assert.equal(out.d, false);
	assert.equal(out.d0, false);
	assert.equal(out.e, 7);
	assert.equal(out.eo, 7);
	// Only the candidates (3, 6, 5, then 5 again in offerable) were asked for a spell, not all six items.
	assert.ok(out.an[2] <= 5, JSON.stringify(out.an));
	assert.equal(out.an[0], 0);
});

test('the priorities hold: use items, then accept starters, then the log item, then the bag', () => {
	const [out] = run(`
for id = 1, 6 do q.items[id] = { name = "Item" .. id, spell = 900 + id } end
q.addItem(0, 1, 1); q.addItem(0, 2, 2); q.addItem(0, 3, 3); q.addItem(0, 4, 4)
recs[101] = { [F.ITEMS] = 1 }
q.specialItems[101] = 2
local function both(goals, raw)
	local view = { goals = goals }
	return { B.ChooseQuestItem(view, raw) or false, oldChoose(view, raw) or false }
end
local open = { t = "kill", quest = 101, status = "active" }
emit({
	bag = both({ open }),
	log = (function() q.log[101] = true; return both({ open }) end)(),
	starter = both({ open, { t = "accept", quest = 102, status = "pending" } }, { false, { item = 3 } }),
	use = both({ open, { t = "accept", quest = 102, status = "pending" }, { t = "use", quest = 103, status = "active", item = 4 } }, { false, { item = 3 } }),
})`);
	assert.deepEqual(out.log, [2, 2]);
	assert.deepEqual(out.starter, [3, 3]);
	assert.deepEqual(out.use, [4, 4]);
	assert.equal(out.bag[0], out.bag[1]);
});

test('a database that cannot list records still gets the full walk with the same answer', () => {
	const [out] = run(`
for id = 1, 4 do q.items[id] = { name = "Item" .. id, spell = 900 + id } end
q.addItem(0, 1, 1); q.addItem(0, 2, 2); q.addItem(0, 3, 3)
recs[101] = { [F.ITEMS] = 3 }
QDB.QuestRecord = nil
local view = { goals = { { t = "kill", quest = 101, status = "active" } } }
emit({ B.ChooseQuestItem(view) or false, oldChoose(view) or false })`);
	assert.deepEqual(out, [3, 3]);
});

test('Client.SlotID: the id from the client, nil for an empty slot, the info table without the call', () => {
	const [out] = run(`
q.addItem(0, 1, 77)
local a, b = Client.SlotID(0, 1), Client.SlotID(0, 2)
C_Container.GetContainerItemID = nil
emit({ a = a or false, b = b or false, c = Client.SlotID(0, 1) or false, d = Client.SlotID(0, 2) or false })`);
	assert.deepEqual(out, { a: 77, b: false, c: 77, d: false });
});
