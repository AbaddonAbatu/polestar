'use strict';
// Players here (#6840). The game delivers the two result sets independently.
// The secure button runs a /who macro. No Lua call to SendWho can substitute for it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const SETUP = `
w, p, g = stub.world, stub.party, stub.groupfinder
w.addMap(1429, { name = "Elwynn Forest", c = 0, left = 1500, right = -1500, top = 500, bottom = -1500 })
w.moveTo(1429, 48.5, 42.5)
w.setZone("Elwynn Forest", "Northshire Abbey")
w.setLevel(8)
w.accept(7, { { text = "Kobold Vermin slain: 0/10", required = 10 } }, "Kobold Camp Cleanup")
GF = Polestar.GroupFinder
ns = GF.Private
H = ns.Here
ns.PolestarStepQuests = function() return { 7 } end

function player(name, level)
	return { fullName = name, level = level or 8, filename = "MAGE", area = "Northshire Abbey" }
end
who, routed, sends = { player("Ana") }, false, 0
C_FriendList = {
	GetNumWhoResults = function() return #who, #who end,
	GetWhoInfo = function(i) return who[i] end,
	GetWhoToUi = function() return routed end,
	SetWhoToUi = function(on) routed = on end,
	SendWho = function() sends = sends + 1 end,
}
searches, listings = {}, {}
C_LFGList = {
	GetAvailableCategories = function() return { 3 } end,
	GetAvailableActivities = function() return { 12, 14 } end,
	GetActivityInfoTable = function(id) return { fullName = id == 12 and "Westfall" or "Elwynn Forest" } end,
	Search = function(cat, _, _, _, _, _, ids) table.insert(searches, { cat, ids }) end,
	GetSearchResults = function()
		local ids = {}
		for i in ipairs(listings) do ids[i] = i end
		return #ids, ids
	end,
	GetSearchResultInfo = function(i) return listings[i] end,
}
function results()
	stub.fire("WHO_LIST_UPDATE")
	stub.fire("LFG_LIST_SEARCH_RESULTS_RECEIVED")
	stub.advance(0.1)
end
function reply(name, text) stub.fire("CHAT_MSG_WHISPER", text, name .. "-TestRealm") end
function clickSearch()
	local button, ran = ns.UI.HereButton(), {}
	button.secure = button.template:find("SecureActionButtonTemplate") ~= nil -- use secure delivery in stub.mouseClick
	stub.mouseClick(button, ran)
	return ran
end
stub.advance(8)
`;

function run(script) {
	return runAddon({
		stubs: ['stub_world.lua', 'stub_party.lua', 'stub_groupfinder.lua'],
		addons: ['Polestar'], login: true, script: `${SETUP}\n${script}`,
	}).emitted;
}

test('one click searches the zone despite a failed channel join and keeps the selected quest', () => {
	const [before, quests, actions, cooldown, combat, searches, traffic] = run(`
	ns.PolestarStepQuests = function() return {} end
	ns.SetEnabled(false)
	JoinTemporaryChannel = function() end
	ns.SetEnabled(true)
	GF.FindFor(7)
	stub.advance(8)
	results() -- unrelated searches made by hand
	emit({ #searches, #H.List(), routed })
	emit(H.Quests())
	stub.cvars.ActionButtonUseKeyDown = "1"
	emit(clickSearch())
	results()
	stub.advance(14)
	emit(#clickSearch())
	stub.advance(1)
	stub.inCombat = true
	emit(#clickSearch())
	emit(searches)
	emit({ sends, #p.sent, #p.chat, #g.invited })
`);
	assert.deepEqual(before, [0, 0, false]);
	assert.deepEqual(quests, [7]);
	assert.deepEqual(actions, [['macro', '/who z-"Elwynn Forest"']]);
	assert.equal(cooldown, 0);
	assert.equal(combat, 0);
	assert.deepEqual(searches, [[3, [14]]]);
	assert.deepEqual(traffic, [0, 0, 0, 0]);
});

test('zone search comes first while the channel is unavailable and steps aside on recovery', () => {
	const [before, actions, restored, retry] = run(`
	g.channels.PSGroupFinder = nil
	GF.Show()
	local button
	for _, frame in ipairs(stub.frames) do
		local _, target = frame:GetPoint()
		if frame.template == "SecureActionButtonTemplate" and target and target:GetText() == "Find players in this zone" then
			button = frame
		end
	end
	assert(button and button:IsVisible())
	local _, zone = button:GetPoint()
	local search = ns.UI.SearchButton()
	local function y(f) return select(5, f:GetPoint()) end
	stub.RunScript(button, "OnEnter")
	assert(table.concat(GameTooltip.lines, " "):find("/polestar finder test", 1, true))
	stub.RunScript(button, "OnLeave")
	emit({ y(zone) > y(search), search:GetText(), ns.UI.Empty():IsShown(), #searches })
	button.secure = true
	local ran = {}
	stub.mouseClick(button, ran)
	emit(ran)
	results()
	g.channels.PSGroupFinder = 4
	stub.advance(1.1)
	emit({ button:IsVisible(), button:GetNumPoints(), ns.UI.HereButton():IsVisible(), search:GetText(), #searches })
	ns.Channels.SetStatus("CHANNEL", "fail", "InvalidChannel")
	assert(button:IsVisible() and search:IsEnabled())
	stub.mouseClick(search, {})
	emit({ button:IsVisible(), ns.Session.Active(), ns.UI.StopShown(), #searches })
`);
	assert.deepEqual(before, [true, 'Retry quest search', false, 0]);
	assert.deepEqual(actions, [['macro', '/who z-"Elwynn Forest"']]);
	assert.deepEqual(restored, [false, 0, true, 'Find a group', 1]);
	assert.deepEqual(retry, [false, true, true, 1]);
});

test('a disabled channel and a step without a quest still let the player browse and select a quest (#6882)', () => {
	const [hint, before, after] = run(`
	ns.PolestarStepQuests = function() return {} end
	GetChannelList = function() return 1, "General", false, 4, "PSGroupFinder", true end
	g.channels.PSGroupFinder = 4
	GF.Show()
	assert(ns.UI.Empty():IsVisible())
	emit(ns.UI.Empty():GetText())
	clickSearch()
	results()
	emit({ #H.List(), H.AskText(H.List()[1]) ~= nil, ns.UI.SearchButton():IsEnabled() })
	GF.FindFor(7)
	emit({ H.Quests()[1], H.AskText(H.List()[1]) ~= nil, ns.UI.Empty():IsShown(), #searches })
`);
	assert.match(hint, /Right-click an open quest/);
	assert.deepEqual(before, [1, false, false]);
	assert.deepEqual(after, [7, true, false, 1]);
});

test('a quote or newline in the zone cannot become a macro', () => {
	const actions = run(`
	GF.Show()
	for _, name in ipairs({ 'Elwynn "Forest"', "Elwynn\\nForest" }) do
		w.setZone(name)
		emit(#clickSearch())
		stub.advance(16)
	end
`);
	assert.deepEqual(actions, [0, 0]);
});

test('merge zone listings and /who, exclude self and party with surnames, rank by listing, eligibility and level', () => {
	const [names, group, low] = run(`
	p.join("Bo", nil, "Smith")
	Polestar.QuestDB.QuestRecord = function() return { [Polestar.QuestDB.F.MIN] = 7 } end
	who = { player("Bo Smith"), player("Testchar Doe"), player("Cy", 6), player("Dan", 12), player("Eve"), player("Ana", 10) }
	listings = {
		{ leaderName = "Ana-TestRealm", numMembers = 3, activityIDs = { 14 } },
		{ leaderName = "West", numMembers = 1, activityID = 12 },
		{ leaderName = "Gone", numMembers = 1, activityID = 14, isDelisted = true },
	}
	H.Search()
	stub.fire("LFG_LIST_SEARCH_RESULTS_RECEIVED")
	stub.fire("WHO_LIST_UPDATE")
	stub.advance(0.1)
	local list, names = H.List(), {}
	for i, e in ipairs(list) do names[i] = ns.ShortName(e.name) end
	emit(names)
	emit({ list[1].listed, list[1].size, list[1].level, list[1].class })
	emit(list[#list].low)
`);
	assert.deepEqual(names, ['Ana', 'Eve', 'Dan', 'Cy']);
	assert.deepEqual(group, [true, 3, 10, 'MAGE']);
	assert.equal(low, 7);
});

test('a group leader keeps their own level and class in either reply order, even without the leader API', () => {
	const states = run(`
	Polestar.QuestDB.QuestRecord = function() return { [Polestar.QuestDB.F.MIN] = 7 } end
	who = { player("Ana", 10) }
	listings = { { leaderName = "Ana-TestRealm", numMembers = 3, activityID = 14 } }
	C_LFGList.GetSearchResultPlayerInfo = function()
		return { name = "Bo", level = 5, classFilename = "ROGUE", isLeader = false }
	end
	C_LFGList.GetSearchResultLeaderInfo = function()
		return { name = "Ana-TestRealm", level = 10, classFilename = "MAGE" }
	end
	local function check(first, second)
		H.Search()
		stub.fire(first)
		stub.fire(second)
		local e = H.Get("ana")
		emit({ e.level, e.class, e.low or false })
		stub.advance(16)
	end
	local whoEvent, lfg = "WHO_LIST_UPDATE", "LFG_LIST_SEARCH_RESULTS_RECEIVED"
	check(whoEvent, lfg)
	check(lfg, whoEvent)
	C_LFGList.GetSearchResultLeaderInfo = nil
	check(whoEvent, lfg)
	`);
	assert.deepEqual(states, Array(3).fill([10, 'MAGE', false]));
});

test('missing names leave results incomplete, but a deliberately excluded player does not', () => {
	const states = run(`
	local function check()
		H.Search()
		results()
		emit({ #H.List(), H.Missing() })
		stub.advance(15)
	end
	listings = { { numMembers = 2, activityID = 14 } }
	who = {}
	check()
	listings = {}
	who = { { level = 8 } }
	check()
	who = { player("Testchar") }
	check()
	`);
	assert.deepEqual(states, [[0, 1], [0, 1], [0, 0]]);
});

test('open listings and nearby players precede full parties, with size only where known', () => {
	const [names, status, enabled] = run(`
	who = { player("Zoe"), player("Ana") }
	listings = {
		{ leaderName = "Ana", numMembers = 5, activityID = 14 },
		{ leaderName = "Bo", numMembers = 3, activityID = 14 },
		{ leaderName = "Cy", numMembers = 1, activityID = 14 },
	}
	GF.Show()
	clickSearch()
	stub.fire("LFG_LIST_SEARCH_RESULTS_RECEIVED")
	stub.fire("WHO_LIST_UPDATE")
	local names, status, enabled = {}, {}, {}
	for _, row in ipairs({ PSGroupFinderHere:GetChildren() }) do
		if row.entry then
			local name = row.entry.name
			names[#names + 1] = name
			status[name] = row.dist:GetText():gsub("|c%x%x%x%x%x%x%x%x", ""):gsub("|r", "")
			enabled[name] = row.whisper:IsEnabled()
		end
	end
	emit(names)
	emit(status)
	emit(enabled)
`);
	assert.deepEqual(names, ['Bo', 'Cy', 'Zoe', 'Ana']);
	assert.deepEqual(status, { Bo: '3/5', Cy: 'Solo', Zoe: '', Ana: '5/5' });
	assert.deepEqual(enabled, { Bo: true, Cy: true, Zoe: true, Ana: false });
});

test('Who routing and the original frame subscriptions recover on reply, timeout and disable', () => {
	const states = run(`
	C_LFGList = nil
	local event = "WHO_LIST_UPDATE"
	WhoFrame, FriendsFrame, LFGWhoListFrame = CreateFrame("Frame"), CreateFrame("Frame"), CreateFrame("Frame")
	for _, frame in ipairs({ WhoFrame, FriendsFrame, LFGWhoListFrame }) do frame:Hide() end
	WhoFrame:RegisterEvent(event)
	LFGWhoListFrame:RegisterEvent(event)
	local function state()
		emit({ routed, WhoFrame:IsEventRegistered(event), FriendsFrame:IsEventRegistered(event),
			LFGWhoListFrame:IsEventRegistered(event), H.Searching(), #H.List() })
	end
	H.Search()
	state()
	results()
	state()
	stub.advance(15)
	H.Search()
	state()
	stub.advance(16)
	results() -- late
	state()
	routed = true -- another addon had already set the route
	H.Search()
	ns.SetEnabled(false)
	results()
	state()
`);
	const waiting = [true, false, false, false, true, 0];
	const idle = [false, true, false, true, false];
	assert.deepEqual(states, [waiting, [...idle, 1], waiting, [...idle, 0], [true, true, false, true, false, 0]]);
});

test('a zone change cancels pending results and restores /who', () => {
	const [state] = run(`
	listings = { { leaderName = "Ana", activityID = 14, numMembers = 1 } }
	H.Search()
	w.setZone("Westfall")
	results()
	emit({ routed, H.Searching(), #H.List() })
`);
	assert.deepEqual(state, [false, false, 0]);
});

test('opening Who before or during a request keeps the player’s search private', () => {
	const [macro, routing, found, restored] = run(`
	WhoFrame = CreateFrame("Frame")
	WhoFrame:RegisterEvent("WHO_LIST_UPDATE")
	WhoFrame:Show()
	emit(H.Search())
	emit({ routed, WhoFrame:IsEventRegistered("WHO_LIST_UPDATE") })
	results()
	emit(#H.List())
	WhoFrame:Hide()
	stub.advance(15)
	H.Search()
	WhoFrame:Show()
	results()
	emit({ #H.List(), routed, WhoFrame:IsEventRegistered("WHO_LIST_UPDATE") })
`);
	assert.equal(macro, null);
	assert.deepEqual(routing, [false, true]);
	assert.equal(found, 0);
	assert.deepEqual(restored, [0, false, true]);
});

test('the Group Finder Who tab owns its results even if opened during a zone search', () => {
	const [before, during, after, actions] = run(`
	local event = "WHO_LIST_UPDATE"
	LFGWhoListFrame = CreateFrame("Frame")
	LFGWhoListFrame:RegisterEvent(event)
	LFGWhoListFrame:Show()
	listings = { { leaderName = "Bo", numMembers = 1, activityID = 14 } }
	GF.Show()
	local function state()
		emit({ routed, LFGWhoListFrame:IsEventRegistered(event), #searches, #H.List(), H.Get("ana") ~= nil })
	end
	local actions = clickSearch()
	state()
	results()
	LFGWhoListFrame:Hide()
	stub.advance(15)
	clickSearch()
	LFGWhoListFrame:Show()
	state()
	results()
	state()
	emit(#actions)
	`);
	assert.deepEqual(before, [false, true, 1, 0, false]);
	assert.deepEqual(during, [false, true, 2, 0, false]);
	assert.deepEqual(after, [false, true, 2, 1, false]);
	assert.equal(actions, 0);
});

test('a blocked refresh keeps the last results and lets the player retry immediately', () => {
	const [blocked, retry] = run(`
	GF.Show()
	clickSearch()
	results()
	stub.advance(15)
	WhoFrame = CreateFrame("Frame")
	WhoFrame:Show()
	C_LFGList.Search = function() return false end
	emit({ #clickSearch(), H.Searching(), H.Cooldown(), #H.List() })
	WhoFrame:Hide()
	emit({ #clickSearch(), H.Searching(), H.Cooldown(), #H.List() })
`);
	assert.deepEqual(blocked, [0, false, 0, 1]);
	assert.deepEqual(retry, [1, true, 15, 0]);
});

test('only readable replies count as an empty search, and a partial result remains usable', () => {
	const labels = run(`
	GF.Show()
	local function check()
		clickSearch()
		results()
		for _, region in ipairs({ PSGroupFinderHere:GetRegions() }) do
			local text = region.GetText and region:GetText()
			if text and text:find("Elwynn Forest") then emit(text) end
		end
		stub.advance(15)
	end
	who = {}
	check()
	C_LFGList.GetSearchResults = function() error("unavailable") end
	check()
	who = { player("Ana") }
	check()
	emit(H.CanAsk(H.List()[1]))
	C_LFGList = nil
	C_FriendList.GetNumWhoResults = function() error("unavailable") end
	check()
	C_FriendList = nil
	check()
`);
	assert.match(labels[0], /0 found/);
	assert.match(labels[1], /Search incomplete/);
	assert.match(labels[2], /1 found \(partial\)/);
	assert.equal(labels[3], true);
	assert.match(labels[4], /Search incomplete/);
	assert.match(labels[5], /Search unavailable/);
});

test('activity changes invalidate the zone lookup without triggering another search', () => {
	const [before, after] = run(`
	C_FriendList = nil
	H.Search()
	results()
	stub.advance(15)
	C_LFGList.GetAvailableActivities = function() return { 853 } end
	C_LFGList.GetActivityInfoTable = function() return { fullName = "Elwynn Forest" } end
	listings = { { leaderName = "Ana", numMembers = 2, activityID = 853 } }
	stub.fire("LFG_LIST_AVAILABILITY_UPDATE")
	emit(#searches)
	H.Search()
	results()
	emit({ searches[2][2][1], #H.List() })
`);
	assert.equal(before, 1);
	assert.deepEqual(after, [853, 1]);
});

test('Players here leaves a visible, busy or previously selected WoW search alone', () => {
	const states = run(`
	LFGBrowseFrame = CreateFrame("Frame")
	local browse = LFGBrowseFrame
	local category = 0
	browse.CategoryDropdown = { GetValue = function() return category end }
	listings = { { leaderName = "Bo", numMembers = 3, activityID = 14 } }
	local function check(open)
		emit(H.Search())
		if open then browse:Show() end
		results()
		emit({ #searches, #H.List(), H.List()[1].name })
		stub.advance(15)
	end
	browse:Show()
	check()
	browse:Hide()
	browse.searching = true
	check()
	browse.searching, category = false, 2
	check()
	category = 0
	check(true)
	browse:Hide()
	C_LFGList.GetFilteredSearchResults = function() return 0, {} end
	check()
`);
	for (const [i, expected] of [0, 0, 0, 1, 2].entries()) {
		assert.equal(states[2 * i], '/who z-"Elwynn Forest"');
		assert.deepEqual(states[2 * i + 1], [expected, 1, 'Ana']);
	}
});

test('a group listed through LFG alone can only be asked to invite', () => {
	const [macro, name, line, invites] = run(`
	C_FriendList = nil
	ns.Set("hereAutoInvite", true)
	C_LFGList.GetSearchResults = nil
	C_LFGList.GetFilteredSearchResults = function() return { 1 } end
	listings = { { leaderName = "Ana", activityID = 14, numMembers = 2 } }
	emit(H.Search())
	results()
	local e = H.List()[1]
	emit(e.name)
	H.Invite(e)
	H.Ask(e)
	emit(p.chat[1].text)
	reply("Ana", "yes")
	emit(#g.invited)
`);
	assert.equal(macro, null);
	assert.equal(name, 'Ana');
	assert.match(line, /invite me/i);
	assert.equal(invites, 0);
});

test('a solo invitation waits for listings and needs permission, room and a player outside the party', () => {
	const [blocked, invited] = run(`
	who = { player("Ana"), player("Bo") }
	H.Search()
	stub.fire("WHO_LIST_UPDATE")
	H.Invite(H.List()[1]) -- still waiting to find out if this player leads a group
	stub.fire("LFG_LIST_SEARCH_RESULTS_RECEIVED")
	local a, b = unpack(H.List())
	p.join(b.name)
	H.Invite(b)
	C_PartyInfo.CanInvite = function() return false end
	H.Invite(a)
	C_PartyInfo.CanInvite = function() return true end
	for _, name in ipairs({ "Cy", "Dan", "Eve" }) do p.join(name) end
	H.Invite(a)
	emit(#g.invited)
	p.leave("Eve")
	H.Invite(a)
	H.Invite(a)
	emit(g.invited)
`);
	assert.equal(blocked, 0);
	assert.deepEqual(invited, ['Ana']);
});

test('Ask on page two whispers the preview once across searches and never auto-invites by default', () => {
	const [preview, chat, target, invites] = run(`
	local send = C_ChatInfo.SendChatMessage
	C_ChatInfo.SendChatMessage = function(text, kind, lang, name) target = name; send(text, kind, lang, name) end
	who = { player("Ana"), player("Bo"), player("Cy"), player("Dan"), player("Eve"), player("Fay"), player("Gia") }
	GF.Show()
	clickSearch()
	results()
	local first, nextPage
	for _, child in ipairs({ PSGroupFinderHere:GetChildren() }) do
		if child.entry and not first then first = child end
		if child:GetText() == ">" then nextPage = child end
	end
	stub.mouseClick(nextPage, {})
	emit(first.whisper.psTip())
	stub.mouseClick(first.whisper, {})
	stub.mouseClick(first.whisper, {})
	stub.advance(15)
	clickSearch()
	results()
	H.Ask(H.List()[7])
	reply("Gia", "yes")
	emit(p.chat)
	emit(target)
	emit(#g.invited)
`);
	assert.match(preview, /\|Hquest:7:/);
	assert.match(preview, /Elwynn Forest/);
	assert.doesNotMatch(preview, /reply yes/i);
	assert.deepEqual(chat.map(c => [c.chatType, c.text]), [['WHISPER', preview]]);
	assert.equal(target, 'Gia');
	assert.equal(invites, 0);
});

test('the selected quest survives an unanswered channel search while choosing whom to ask', () => {
	const [active, ended, line] = run(`
	w.accept(33, { { text = "Pelts: 0/8", required = 8 } }, "Wolves Across the Border")
	GF.FindFor(33)
	emit(ns.Session.Active())
	H.Search()
	results()
	stub.advance(11)
	emit(not ns.Session.Active())
	H.Ask(H.List()[1])
	emit(p.chat[1].text)
`);
	assert.ok(active && ended);
	assert.match(line, /\|Hquest:33:/);
	assert.doesNotMatch(line, /\|Hquest:7:/);
});

test('a failed whisper does not arm an automatic invitation', () => {
	const [asked, invites] = run(`
	ns.Set("hereAutoInvite", true)
	C_ChatInfo.SendChatMessage = function() return false end
	H.Search()
	results()
	emit(H.Ask(H.List()[1]))
	reply("Ana", "yes")
	emit(#g.invited)
`);
	assert.equal(asked, false);
	assert.equal(invites, 0);
});

const LAST_SPOT = `
	ns.Set("hereAutoInvite", true)
	for _, name in ipairs({ "Bo", "Dean", "Fay" }) do p.join(name) end
	who = { player("Ana"), player("Leo"), player("Zoe") }
	H.Search()
	results()
	for _, e in ipairs(H.List()) do H.Ask(e) end
	reply("Zoe", "ja")
	reply("Leo", "yes")
	reply("Ana", "oui")
`;

test('one place left reserves one invitation, then takes replies in order as room opens', () => {
	const [first, full, next, last] = run(LAST_SPOT + `
	emit({ #g.invited, H.State(H.Get("leo")), H.CanInvite(H.Get("ana")) })
	p.join("Zoe")
	stub.advance(61, 1)
	emit(#g.invited)
	p.leave("Bo")
	emit({ #g.invited, H.State(H.Get("leo")), H.State(H.Get("ana")) })
	stub.advance(61, 1)
	emit(g.invited)
`);
	assert.deepEqual(first, [1, 'queued', false]);
	assert.equal(full, 1);
	assert.deepEqual(next, [2, 'invited', 'queued']);
	assert.deepEqual(last, ['Zoe', 'Leo', 'Ana']);
});

test('a queued player can withdraw without losing the next reply', () => {
	const [declined, invited] = run(LAST_SPOT + `
	reply("Leo", "нет, спасибо!")
	reply("Leo", "yes")
	emit(H.State(H.Get("leo")))
	stub.advance(61, 1)
	emit(g.invited)
`);
	assert.equal(declined, 'declined');
	assert.deepEqual(invited, ['Zoe', 'Ana']);
});

test('joining while a refresh has no rows ends the wait, even after leaving', () => {
	const [invited] = run(LAST_SPOT + `
	stub.advance(15)
	H.Search()
	p.join("Leo")
	p.leave("Leo")
	results()
	stub.advance(61, 1)
	emit(g.invited)
`);
	assert.deepEqual(invited, ['Zoe', 'Ana']);
});

test('delayed invitations never survive cancellation or a different quest', () => {
	const states = run(`
	for i = 1, 6 do
		p.disband()
		H.Clear()
		ns.SetEnabled(false)
		ns.SetEnabled(true)
		ns.PolestarStepQuests = function() return { 7 } end
		g.invited = {}
		${LAST_SPOT}
		if i == 1 then H.Clear()
		elseif i == 2 then ns.Set("hereAutoInvite", false)
		elseif i == 3 then ns.PolestarStepQuests = function() return {} end
		elseif i == 4 then p.disband()
		elseif i == 5 then ns.Comm.StopSearch()
		else p.join("Zoe"); stub.advance(301, 1); p.leave("Bo") end
		stub.advance(61, 1)
		emit(#g.invited)
	end
`);
	assert.deepEqual(states, [1, 1, 1, 1, 1, 1]);
});

test('Players here understands short yes and no replies across the game and addon languages', () => {
	run(`
	ns.Set("hereAutoInvite", true)
	who = { player("Ana"), player("Bo") }
	H.Search()
	results()
	for i, pair in ipairs({
		{ "Yes", "no" }, { "ja", "  NEIN " }, { "oui", "Non" }, { "SÍ", "no" },
		{ "sì", "No" }, { "sim", "Não" }, { "Да", "нЕТ" }, { "evet", "hayır" },
		{ "네", "아니요" }, { "예", "아니오" }, { "是", "否" }, { "可以", "不用" },
		{ "si", "nao" }, { "好", "不" }, { "好的", "不要" }, { "是的", "不是" },
		{ "claro", "NÃO" }, { "ok", "아뇨" }, { "sure", "不行" }, { "inv", "hayir" },
		{ "Ja, gerne!", "Nein, danke." }, { "klar ja", "no thanks" }, { "ja, genre", "non merci" },
		{ "yes, please!", "no, gracias" }, { "inv me pls", "no grazie" }, { "bitte ja danke", "não, obrigado" },
		{ "gerne", "hayır teşekkürler" }, { "네 감사합니다", "아니요 감사합니다" }, { "好，謝謝！", "不用，谢谢。" },
	}) do
		for _, e in ipairs(H.List()) do assert(H.Ask(e)) end
		reply("Bo", pair[2])
		reply("Bo", pair[1])
		assert(H.State(H.Get("bo")) == "declined", pair[2])
		reply("Ana", pair[1])
		assert(#g.invited == i and g.invited[i] == "Ana", pair[1])
		stub.advance(301, 301)
	end
`);
});

test('a Turkish interface keeps foreign replies, custom messages and ambiguous whispers distinct', () => {
	const [line, custom, invites] = run(`
	Polestar.Names.Language = function() return "trTR" end
	ns.Set("hereAutoInvite", true)
	who = { player("Ana"), player("Bo"), player("Cy"), player("Dan"), player("Eve") }
	H.Search()
	results()
	emit(H.AskText(H.Get("ana")))
	ns.Set("hereMsg", "Grup?")
	emit(H.AskText(H.Get("ana")))
	for _, e in ipairs(H.List()) do assert(H.Ask(e)) end
	for _, text in ipairs({ "?", "ja?", "sí pero no", "да нет", "好像不行", "1", "da", "y",
		"ja, aber heute nicht", "ich hab ja schon eine Gruppe", "no inv", "don't invite me",
		"bitte", "genre", "thanks!", "ja ja ja ja ja", "yes please?" }) do
		reply("Eve", text)
		assert(H.State(H.Get("eve")) == "asked", text)
	end
	reply("Ana", "oui")
	reply("Bo", "sim")
	reply("Cy", "inv")
	reply("Dan", "HAYIR")
	reply("Dan", "evet")
	emit(g.invited)
`);
	assert.match(line, /reply yes in your language/i);
	assert.equal(custom, 'Grup?');
	assert.deepEqual(invites, ['Ana', 'Bo', 'Cy']);
});

test('opt-in replies require a clear yes from the asked player within five minutes and room in the group', () => {
	const [before, no, accepted, invited] = run(`
	ns.Set("hereAutoInvite", true)
	who = { player("Ana Smith"), player("Bo"), player("Cy"), player("Dan") }
	H.Search()
	results()
	local byName = {}
	for _, e in ipairs(H.List()) do byName[e.name] = e; H.Ask(e) end
	reply("Ana Jones", "yes")
	stub.fire("CHAT_MSG_WHISPER", "yes", "Ana Smith-OtherRealm")
	reply("Ana Smith", "sure, but later")
	reply("Bo", "no")
	reply("Bo", "yes")
	emit(#g.invited)
	emit(H.State(byName.Bo))
	reply("Ana Smith", "ja")
	emit(#g.invited)
	reply("Ana Smith", "yes")
	p.join("Eve")
	C_PartyInfo.CanInvite = function() return false end
	reply("Cy", "oui")
	p.disband()
	stub.advance(301, 1)
	reply("Dan", "yes")
	emit(g.invited)
`);
	assert.equal(before, 0);
	assert.equal(no, 'declined');
	assert.equal(accepted, 1);
	assert.deepEqual(invited, ['Ana Smith']);
});

test('a player joining with a surname during refresh cannot trigger an invite after leaving', () => {
	const [found, member, invited] = run(`
	ns.Set("hereAutoInvite", true)
	p.join("Bo Stone")
	who = { player("Bo Stone"), player("Ana Smith") }
	H.Search()
	results()
	emit(#H.List())
	H.Ask(H.List()[1])
	stub.advance(15)
	H.Search()
	p.join("Ana", nil, "Smith")
	emit(ns.Matcher.InGroup("Ana Smith"))
	p.leave("Ana")
	results()
	reply("Ana Smith", "yes")
	emit(#g.invited)
`);
	assert.equal(found, 1);
	assert.equal(member, true);
	assert.equal(invited, 0);
});

test('a protected Who frame keeps the subscription and stops just the Who query', () => {
	const [idle, routed, listening, macro, searches] = run(`
	WhoFrame = CreateFrame("Frame")
	WhoFrame:Hide()
	WhoFrame:RegisterEvent("WHO_LIST_UPDATE")
	WhoFrame.UnregisterEvent = function() error("protected") end
	local macro = H.Search()
	stub.advance(16)
	emit(not H.Searching())
	emit(routed)
	emit(WhoFrame:IsEventRegistered("WHO_LIST_UPDATE"))
	emit(macro)
	emit(#searches)
`);
	assert.equal(idle, true);
	assert.equal(routed, false);
	assert.equal(listening, true);
	assert.equal(macro, null);
	assert.equal(searches, 1);
});

test('50 players reuse six rows and a cached zone activity, with no background queries or idle sorts', () => {
	const [first, idle, second] = run(`
	local scans, sorts, reads = 0, 0, 0
	local activities, sort, read = C_LFGList.GetAvailableActivities, table.sort, C_FriendList.GetWhoInfo
	C_LFGList.GetAvailableActivities = function(...) scans = scans + 1; return activities(...) end
	C_FriendList.GetWhoInfo = function(...) reads = reads + 1; return read(...) end
	table.sort = function(t, ...)
		if t == H.List() then sorts = sorts + 1 end
		return sort(t, ...)
	end
	for i = 1, 50 do who[i] = player("Test" .. i, 5 + i) end
	GF.Show()
	local function state()
		local rows = 0
		for _, child in ipairs({ PSGroupFinderHere:GetChildren() }) do
			if child.whisper then rows = rows + 1 end
		end
		emit({ #H.List(), rows, #searches, scans, reads, sorts })
	end
	clickSearch()
	results()
	state()
	stub.advance(30, 1)
	state()
	clickSearch()
	results()
	state()
`);
	assert.deepEqual(first.slice(0, 5), [50, 6, 1, 1, 50]);
	assert.equal(first[5], 1);
	assert.deepEqual(idle, first);
	assert.deepEqual(second.slice(0, 5), [50, 6, 2, 1, 100]);
});

test('changing the selected quest during cooldown refreshes the level hint and cancels an older invite', () => {
	const [before, after, invited] = run(`
	w.accept(33, { { text = "Pelts: 0/8", required = 8 } }, "Wolves Across the Border")
	Polestar.QuestDB.QuestRecord = function(id) return { [Polestar.QuestDB.F.MIN] = id == 33 and 9 or 2 } end
	ns.Set("hereAutoInvite", true)
	GF.FindFor(33)
	clickSearch()
	results()
	local e = H.List()[1]
	emit(e.low)
	H.Ask(e)
	GF.FindFor(7)
	emit({ H.Quests()[1], e.low == nil })
	reply("Ana", "yes")
	emit(#g.invited)
`);
	assert.equal(before, 9);
	assert.deepEqual(after, [7, true]);
	assert.equal(invited, 0);
});

test('closing the panel cancels both outstanding searches and releases the Who list', () => {
	const [closed, stale] = run(`
	GF.Show()
	clickSearch()
	GF.Hide()
	emit({ PSGroupFinderHere:IsShown(), H.Searching(), routed })
	results()
	emit(#H.List())
`);
	assert.deepEqual(closed, [false, false, false]);
	assert.equal(stale, 0);
});

test('closing Players here cancels consent without letting a new search repeat the whisper', () => {
	const [whispers, invites] = run(`
	ns.Set("hereAutoInvite", true)
	GF.Show()
	clickSearch()
	results()
	H.Ask(H.List()[1])
	PSGroupFinderHere:Hide()
	stub.advance(15)
	clickSearch()
	results()
	H.Ask(H.List()[1])
	reply("Ana", "yes")
	emit(#p.chat)
	emit(#g.invited)
`);
	assert.equal(whispers, 1);
	assert.equal(invites, 0);
});

test('Hide Polestar detaches both secure search buttons and keeps the selected quest when shown again', () => {
	const [hidden, restored] = run(`
	stub.cascadeVisibility = true
	w.accept(33, { { text = "Pelts: 0/8", required = 8 } }, "Wolves Across the Border")
	GF.FindFor(33)
	stub.advance(11)
	local search = ns.UI.HereButton()
	listings = { { leaderName = "Ana", activityID = 14, numMembers = 2 } }
	clickSearch()
	stub.fire("LFG_LIST_SEARCH_RESULTS_RECEIVED") -- /who is still pending
	local again
	for _, frame in ipairs(stub.frames) do
		local _, target = frame:GetPoint()
		if frame.template == "SecureActionButtonTemplate" and target and target:GetParent() == PSGroupFinderHere then again = frame end
	end
	assert(again and again:IsVisible() and search:IsVisible() and routed)
	Polestar.SetHidden(true)
	emit({ search:IsShown(), again:IsShown(), search:GetNumPoints(), again:GetNumPoints(), routed })
	Polestar.SetHidden(false)
	emit({ search:IsVisible(), again:IsVisible(), H.Quests()[1], H.List()[1].name })
`);
	assert.deepEqual(hidden, [false, false, 0, 0, false]);
	assert.deepEqual(restored, [true, true, 33, 'Ana']);
});
