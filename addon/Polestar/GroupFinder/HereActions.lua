-- Players here: one whisper per click, never on a search or a reply.
-- Keep the contact across fresh /who results for five minutes. A reply
-- must match the full name (surname and any foreign realm included).
local ns = select(2, ...).GroupFinder.Private
local Here, Messages, Group = ns.Here, ns.Messages, ns.Group
local WINDOW = 300
local contacts, pending, queue = {}, {}, {}

local function remember(e, state, ids)
	local key = e.key
	local c = { key = key, name = e.name, state = state, quest = ids[1], untilAt = ns.Now() + WINDOW }
	c.auto = state == "asked" and ns.Get("hereAutoInvite")
	contacts[key] = c
	if state == "invited" then pending[c] = true end
	ns.After(WINDOW, function()
		if contacts[key] == c then
			contacts[key] = nil
			ns.Fire("HERE")
		end
	end)
	ns.Fire("HERE")
	return c
end

function Here.State(e)
	local c = contacts[e.key]
	if c and c.untilAt > ns.Now() then return c.state end
end

function Here.CanAsk(e)
	if not Here.Current(e) or Here.State(e) or Group.SelfBusy() or not Messages.Enabled("here") then return false end
	if e.size > 0 then return not e.full and not ns.InGroup() and Messages.On("ask") end
	return Group.CanAdd() and Messages.Template("here") ~= ""
end

-- GetNumGroupMembers omits the solo player and unanswered invitations.
local function room()
	local size = math.max(1, Group.PartySize())
	for _ in pairs(pending) do size = size + 1 end
	return size < Group.MAX_PARTY
end

local function eligible(e)
	if not Here.Current(e) or e.size > 0 or Group.SelfBusy() or not Group.CanInvite() then return false end
	local state = Here.State(e)
	return not state or state == "asked" or state == "accepted"
end

function Here.CanInvite(e) return eligible(e) and room() end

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

-- Only an opted-in reply can wait. Recheck the live row and the original
-- quest on release. A failed invite stays manual, never retried on a timer.
local function fill()
	while queue[1] and room() do
		local c = table.remove(queue, 1)
		if c.state == "queued" and c.auto and contacts[c.key] == c and ns.Now() < c.untilAt then
			c.state = "accepted"
			Here.Invite(Here.Get(c.key), c)
		end
	end
end

function Here.Invite(e, reply)
	if not eligible(e) then return false end
	local ids = Here.Quests()
	if not ids[1] or (reply and ids[1] ~= reply.quest) then return false end
	if not room() then
		if reply then
			reply.state = "queued"
			queue[#queue + 1] = reply
		end
		return false
	end
	if not ns.InviteUnit(e.name) then return false end
	ns.Leave.NoteInvite(e.name, ids)
	local c = remember(e, "invited", ids)
	-- Forever's PARTY_INVITE popup lasts 60 seconds. A roster update can
	-- account for the player sooner, without parsing localized chat lines.
	ns.After(60, function()
		if not pending[c] then return end
		pending[c] = nil
		fill()
		ns.Fire("HERE")
	end)
	return true
end

-- A whisper has no locale. Index words once so their order doesn't matter.
local words = {}
local function addWords(kind, list)
	for word in list:gmatch("%S+") do words[word] = kind end
end
addWords("yes", "YES SURE OK INV INVITE JA KLAR GERN GERNE OUI SÍ SÌ SI CLARO SIM ДА EVET 네 예 是 是的 好 好的 可以")
addWords("no", "NO NEIN NON NÃO NAO НЕТ HAYIR 아니요 아니오 아뇨 否 不 不是 不用 不要 不行")
addWords("extra", "ME PLS PLZ PLEASE THANKS THX TY BITTE DANKE GENRE STP MERCI POR FAVOR GRACIAS GRAZIE OBRIGADO OBRIGADA")
addWords("extra", "СПАСИБО ПОЖАЛУЙСТА LÜTFEN TEŞEKKÜRLER 감사합니다 谢谢 謝謝")

-- "ja, gerne" and "inv me pls" are clear. A question, an unknown word
-- or a mix of yes and no leaves the decision to the player.
local function answer(text)
	if text:find("[\128-\255]") then
		text = ns.P.Upper(text):gsub("İ", "I"):gsub("ı", "I") -- independent of the UI's Turkish casing
		text = text:gsub("，", ","):gsub("。", "."):gsub("！", "!")
	else text = text:upper() end
	local result, count = nil, 0
	for word in text:gmatch("[^%s,!.]+") do
		local kind = words[word]
		count = count + 1
		if not kind or count > 4 then return end
		if kind ~= "extra" then
			if result and result ~= kind then return end
			result = kind
		end
	end
	return result
end

ns.RegisterEvent("CHAT_MSG_WHISPER", function(_, text, sender)
	if not next(contacts) then return end
	text, sender = ns.Readable(text), ns.Readable(sender)
	if type(text) ~= "string" or type(sender) ~= "string" then return end
	local key = ns.NameKey(sender)
	local c = contacts[key]
	if not c or ns.Now() >= c.untilAt then return end
	if c.state ~= "asked" and c.state ~= "requested" and c.state ~= "queued" then return end
	local reply = answer(text)
	if reply == "no" then
		c.state = "declined"
	elseif reply == "yes" and c.state == "asked" then
		c.state = "accepted"
		if c.auto and Here.Invite(Here.Get(key), c) then return end
	else return end
	ns.Fire("HERE")
end)

-- A player joining the party ends a pending request, even if they leave
-- and reappear in another search within the five-minute window.
function Here.Cancel(key)
	local c = contacts[key]
	if not c then return end
	c.auto = false
	if c.state == "queued" then c.state = "accepted" end
end

function Here.CancelInvites()
	for key in pairs(contacts) do Here.Cancel(key) end
	if queue[1] then wipe(queue) ns.Fire("HERE") end
end

ns.RegisterEvent("GROUP_ROSTER_UPDATE", function()
	-- Here.lua checks the current rows. An Ask can outlive those rows
	-- while a fresh search is in flight or omits that character.
	for key, c in pairs(contacts) do
		if c.auto and not Here.Get(key) and ns.Matcher.InGroup(c.name) then Here.Cancel(key) end
	end
	if not next(pending) and not queue[1] then return end
	for c in pairs(pending) do
		if ns.Matcher.InGroup(c.name) then pending[c] = nil end
	end
	if queue[1] and not Group.CanInvite() then Here.CancelInvites() else fill() end
	ns.Fire("HERE")
end)
ns.RegisterEvent("GROUP_LEFT", Here.CancelInvites)
ns.On("SELECTION", Here.CancelInvites)

local function clear() wipe(contacts) wipe(queue) end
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
