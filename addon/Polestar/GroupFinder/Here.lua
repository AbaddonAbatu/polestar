-- Players here (#6840). A click starts two independent, one-shot queries.
-- These are potential contacts, never quest matches or auto-group peers.
local ns = select(2, ...).GroupFinder.Private
local P, read = ns.P, ns.Readable
local Here = {}
ns.Here = Here

local GAP, TIMEOUT = 15, 8
local last, zone, activity, who, missing = -math.huge
local rows, players = {}, {}

function Here.List() return rows end
function Here.Missing() return missing end
function Here.Get(key) return players[key] end
function Here.Searching() return who ~= nil or activity ~= nil end
function Here.Cooldown() return math.max(0, GAP - (ns.Now() - last)) end

function Here.Zone()
	local name = read(GetRealZoneText and GetRealZoneText()) or P.Compat.GetZoneText()
	if name and name ~= "" then return name end
	return read(P.Compat.GetMapName(P.Compat.GetUnitZone("player")))
end

function Here.Quests()
	local ids = ns.Announce.Quests()
	for i = #ids, 1, -1 do
		if not ns.Quests.Pending(ids[i]) then table.remove(ids, i) end
	end
	return ids
end

-- Forever's /who includes the surname, UnitName can give just the first
-- name. Use that comparison only for exclusion, never to address a player.
local function excluded(name)
	local first = name:match("^(%S+) ")
	return P.Compat.SenderIsMe(name) or (first and P.Compat.SenderIsMe(first))
		or (ns.InGroup() and ns.Matcher.InGroup(name)) or ns.Comm.Ignored(name)
end

function Here.Current(e)
	return e and players[e.key] == e and (e.listed or not activity)
		and ns.Get("enabled") and zone == Here.Zone() and not excluded(e.name)
end

-- An excluded player is a readable result. An unnamed one is not.
local function add(name, level, class, members)
	name = read(name)
	if type(name) ~= "string" or name == "" then return end
	local key = ns.NameKey(name)
	local e = players[key]
	if not e then
		if excluded(name) then return true end
		e = { name = name, key = key, size = 0, listed = false }
		players[key], rows[#rows + 1] = e, e
	end
	if members then
		e.listed = true
		e.size = members > 1 and members or 0
		e.full = members >= ns.Group.MAX_PARTY or nil
	end
	e.level = read(level) or e.level
	e.class = read(class) or e.class
	return true
end

-- Sort on new results or a quest/level change. Read the packed minimum
-- directly, without building quest objects or scanning on each repaint.
local rankedQuest, rankedLevel
function Here.Rank(id, changed)
	if #rows == 0 then return end
	local me = read(UnitLevel("player")) or 0
	if not changed and rankedQuest == id and rankedLevel == me then return end
	rankedQuest, rankedLevel = id, me
	local q = id and P.QuestDB.QuestRecord(id)
	local need = q and q[P.QuestDB.F.MIN]
	for _, e in ipairs(rows) do
		e.low = need and e.level and e.level < need and need or nil
		e.distance = e.level and math.abs(e.level - me) or math.huge
	end
	table.sort(rows, function(a, b)
		if a.full ~= b.full then return not a.full end
		if a.listed ~= b.listed then return a.listed end
		if a.low ~= b.low then return not a.low end
		if a.distance ~= b.distance then return a.distance < b.distance end
		return a.key < b.key
	end)
end

-- Count only readable replies. A timeout or a failed read leaves the other
-- source's results usable, but cannot turn an incomplete search into "0 found".
local function publish(changed, incomplete)
	if not incomplete then missing = missing - 1 end
	if changed then Here.Rank(Here.Quests()[1], true) end
	ns.Fire("HERE")
end

-- Clients differ in which listing APIs they expose. A missing activity
-- or unavailable listing service must leave the /who search usable.
local function query(fn, ...)
	if fn then
		local ok, a, b = pcall(fn, ...)
		if ok then return read(a), read(b) end
	end
end

-- The native browser and its extensions share one result set. Even a hidden
-- Browse tab receives every search result, with no request ID on the event.
local function browserInUse()
	local f = LFGBrowseFrame
	local category = f and f.CategoryDropdown
	return (f and (f.searching or f:IsVisible()))
		or (LFGListFrame and LFGListFrame:IsVisible())
		or (category and (query(category.GetValue, category) or 0) > 0)
end

local cachedZone, category, cachedID
ns.RegisterEvent("LFG_LIST_AVAILABILITY_UPDATE", function() cachedZone = nil end)
local function listings(api, zone)
	if not (api and api.Search) or browserInUse() then return end
	if cachedZone ~= zone then
		for _, cat in ipairs(query(api.GetAvailableCategories) or {}) do
			for _, id in ipairs(query(api.GetAvailableActivities, cat) or {}) do
				local info = query(api.GetActivityInfoTable, id)
				if info and (read(info.fullName) == zone or read(info.shortName) == zone) then
					cachedZone, category, cachedID = zone, cat, id
					break
				end
			end
			if cachedZone == zone then break end
		end
	end
	if cachedZone ~= zone then return end
	local ok, sent = pcall(api.Search, category, 0, 0, nil, false, nil, { cachedID })
	if ok and sent ~= false then return cachedID end
	cachedZone = nil
	return false
end

local function matches(info, wanted)
	if read(info.activityID) == wanted then return true end
	for _, id in ipairs(read(info.activityIDs) or {}) do
		if read(id) == wanted then return true end
	end
end

-- Slot one is only guaranteed to identify the contact on a solo listing.
local function leader(api, id, info, members)
	local p = query(api.GetSearchResultLeaderInfo, id)
	if p then return p end
	p = query(api.GetSearchResultPlayerInfo, id, 1)
	if members == 1 or (p and (read(p.isLeader) or read(p.name) == read(info.leaderName))) then return p end
end

ns.RegisterEvent("LFG_LIST_SEARCH_RESULTS_RECEIVED", function()
	if not activity then return end
	local wanted, api = activity, C_LFGList
	activity = nil
	if zone ~= Here.Zone() then Here.Clear() return end
	if browserInUse() then ns.Fire("HERE") return end
	local count, ids = query(api and (api.GetFilteredSearchResults or api.GetSearchResults))
	if type(count) == "table" then ids = count end
	if type(ids) ~= "table" then publish(false, count ~= 0) return end
	local incomplete
	for _, id in ipairs(ids) do
		local info = query(api.GetSearchResultInfo, id)
		if not info then
			incomplete = true
		elseif not read(info.isDelisted) and matches(info, wanted) then
			local members = read(info.numMembers)
			if members and members > 0 then
				local p = leader(api, id, info, members)
				if not add(info.leaderName, p and p.level, p and p.classFilename, members) then incomplete = true end
			else
				incomplete = true
			end
		end
	end
	publish(#ids > 0, incomplete)
end)

ns.RegisterEvent("LFG_LIST_SEARCH_FAILED", function()
	if activity then activity, cachedZone = nil, nil ns.Fire("HERE") end
end)

-- Route just this /who to the UI without opening Blizzard's Who list.
-- Only suspend frames that actually subscribed, and never take over an
-- open Who list. Restore after delivery, including on timeout or close.
local WHO, watched = "WHO_LIST_UPDATE", {}
local function whoOpen()
	return (WhoFrame and WhoFrame:IsVisible()) or (LFGWhoListFrame and LFGWhoListFrame:IsVisible())
end

local function restore(op)
	for _, frame in ipairs(op) do pcall(frame.RegisterEvent, frame, WHO) end
	if op.api.SetWhoToUi then pcall(op.api.SetWhoToUi, op.route) end
end

local function cancelWho()
	if not who then return end
	local op = who
	who = nil
	restore(op)
end

local function onWhoOpen()
	if who then cancelWho() ns.Fire("HERE") end
end

local function prepareWho(api, zone)
	if not (api and api.GetNumWhoResults and api.GetWhoInfo) or whoOpen() then return end
	if zone:find('[%c"]') then return end
	who = { api = api, route = query(api.GetWhoToUi) or false }
	if api.SetWhoToUi and not pcall(api.SetWhoToUi, true) then who = nil return end
	for _, key in ipairs({ "FriendsFrame", "WhoFrame", "LFGWhoListFrame" }) do
		local f = _G[key]
		if f and key ~= "FriendsFrame" and not watched[f] then
			f:HookScript("OnShow", onWhoOpen)
			watched[f] = true
		end
		if f and query(f.IsEventRegistered, f, WHO) then
			if not pcall(f.UnregisterEvent, f, WHO) or query(f.IsEventRegistered, f, WHO) then cancelWho() return end
			who[#who + 1] = f
		end
	end
	return '/who z-"' .. zone .. '"'
end

ns.RegisterEvent(WHO, function()
	if not who then return end
	if zone ~= Here.Zone() then Here.Clear() return end
	local op, api = who, who.api
	who = nil
	ns.After(0, function() restore(op) end)
	if whoOpen() then ns.Fire("HERE") return end
	-- The server already filtered by zone. The area's name can be a subzone.
	local count = query(api.GetNumWhoResults)
	if type(count) ~= "number" then ns.Fire("HERE") return end
	local incomplete
	for i = 1, count do
		local p = query(api.GetWhoInfo, i)
		if not p or not add(p.fullName, p.level, p.filename) then incomplete = true end
	end
	publish(count > 0, incomplete)
end)

local function finish()
	cancelWho()
	activity = nil
	ns.Fire("HERE")
end

-- PreClick only. Forever blocks SendWho, including inside a click handler.
function Here.Search()
	if not ns.Get("enabled") or ns.Group.SelfBusy() or Here.Cooldown() > 0 then return end
	local name = Here.Zone()
	if not name or name == "" then return end
	if zone and zone ~= name then Here.Clear() end
	local id = listings(C_LFGList, name)
	local macro = prepareWho(C_FriendList, name)
	if not id and not macro then missing = nil ns.Fire("HERE") return end
	-- A missing activity is normal. A rejected search (false) is a partial failure.
	missing = (id ~= nil and 1 or 0) + (macro and 1 or 0)
	last, zone, rows, players, activity = ns.Now(), name, {}, {}, id or nil
	local request = rows
	ns.After(TIMEOUT, function() if rows == request and Here.Searching() then finish() end end)
	ns.Fire("HERE")
	return macro
end

-- Hide Polestar suspends both searches but preserves the open list.
function Here.Clear(keepResults)
	if not zone then return end
	Here.CancelInvites()
	if not keepResults then zone, rows, players, missing = nil, {}, {}, nil end
	finish()
end

ns.On("ENABLED", function(on) if not on then Here.Clear() end end)
ns.RegisterEvent("PLAYER_LEAVING_WORLD", function() Here.Clear() end)
ns.RegisterEvent("ZONE_CHANGED_NEW_AREA", function() if zone and zone ~= Here.Zone() then Here.Clear() end end)
ns.RegisterEvent("GROUP_ROSTER_UPDATE", function()
	if #rows == 0 then return end
	for i = #rows, 1, -1 do
		local e = rows[i]
		if excluded(e.name) then
			Here.Cancel(e.key)
			players[e.key] = nil
			table.remove(rows, i)
		end
	end
	ns.Fire("HERE")
end)
