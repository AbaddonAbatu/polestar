-- Players here: one whisper per click, never on a search or a reply.
-- Keep the contact across fresh /who results for five minutes. A reply
-- must match the full name (surname and any foreign realm included).
local ns = select(2, ...).GroupFinder.Private
local Here, Messages, Group = ns.Here, ns.Messages, ns.Group
local WINDOW = 300
local contacts = {}

local function remember(e, state, ids)
	local key = e.key
	local c = { state = state, quest = ids[1], auto = ns.Get("hereAutoInvite"), untilAt = ns.Now() + WINDOW }
	contacts[key] = c
	ns.After(WINDOW, function()
		if contacts[key] == c then
			contacts[key] = nil
			ns.Fire("HERE")
		end
	end)
	ns.Fire("HERE")
end

function Here.State(e)
	local c = contacts[e.key]
	if c and c.untilAt > ns.Now() then return c.state end
end

function Here.CanAsk(e)
	if not Here.Current(e) or Here.State(e) or Group.SelfBusy() or not Messages.Enabled("here") then return false end
	if e.size > 0 then return not ns.InGroup() and e.size < Group.MAX_PARTY and Messages.On("ask") end
	return Group.CanAdd() and Messages.Template("here") ~= ""
end

function Here.CanInvite(e)
	if not Here.Current(e) or e.size > 0 or Group.SelfBusy() or not Group.CanAdd() then return false end
	local state = Here.State(e)
	return not state or state == "asked" or state == "accepted"
end

-- Use the same expansion on hover and on click. A listed group can only
-- be asked to invite us, never invited on a reply.
function Here.AskText(e)
	if not Here.CanAsk(e) then return nil end
	local ids = Here.Quests()
	if not ids[1] then return nil end
	return Messages.Expand(e.size > 0 and "ask" or "here", ids), ids
end

function Here.Ask(e)
	local text, ids = Here.AskText(e)
	if not text or not ns.SendChat(text, "WHISPER", e.name) then return false end
	if e.size > 0 then ns.Leave.NoteInvite(e.name, ids) end
	remember(e, e.size > 0 and "requested" or "asked", ids)
	return true
end

function Here.Invite(e, askedQuest)
	if not Here.CanInvite(e) then return false end
	local ids = Here.Quests()
	if not ids[1] or (askedQuest and ids[1] ~= askedQuest) or not ns.InviteUnit(e.name) then return false end
	ns.Leave.NoteInvite(e.name, ids)
	remember(e, "invited", ids)
	return true
end

-- Lua 5.1's lower() can leave an uppercase accented I unchanged.
local YES = { yes = true, sure = true, ok = true, inv = true, ["sí"] = true, ["sÍ"] = true, claro = true, oui = true, ja = true }
ns.RegisterEvent("CHAT_MSG_WHISPER", function(_, text, sender)
	if not next(contacts) then return end
	text, sender = ns.Readable(text), ns.Readable(sender)
	if type(text) ~= "string" or type(sender) ~= "string" then return end
	local key = ns.NameKey(sender)
	local c = contacts[key]
	if not c or (c.state ~= "asked" and c.state ~= "requested") or ns.Now() >= c.untilAt then return end
	local reply = text:lower():match("^%s*(%S+)%s*$")
	local declined = reply == "no" or reply == "nein" or reply == "non"
	if not declined and not (c.state == "asked" and YES[reply]) then return end

	-- A refresh may have replaced this row or found the player in a group.
	-- Consume the reply once, even if the invitation has become impossible.
	c.state = declined and "declined" or "accepted"
	if c.state == "accepted" and c.auto and Here.Invite(Here.Get(key), c.quest) then return end
	ns.Fire("HERE")
end)

-- A player joining the party ends a pending request, even if they leave
-- and reappear in another search within the five-minute window.
function Here.Cancel(key)
	if contacts[key] then contacts[key].auto = false end
end

function Here.CancelInvites()
	for _, c in pairs(contacts) do c.auto = false end
end

local function clear() wipe(contacts) end
ns.RegisterEvent("ZONE_CHANGED_NEW_AREA", clear)
ns.RegisterEvent("PLAYER_LEAVING_WORLD", clear)
ns.On("ENABLED", function(on) if not on then clear() end end)
ns.On("SETTING", function(key)
	if not key then clear() return end
	-- Turning automation off cancels consent for earlier asks, even when
	-- turned back on before a reply arrives.
	if key == "hereAutoInvite" or key == "partyBox" or key == "hereOn" or key == "hereMsg" then
		Here.CancelInvites()
		ns.Fire("HERE")
	end
end)
