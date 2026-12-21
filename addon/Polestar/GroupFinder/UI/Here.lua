-- Players here: one reusable page beside the finder. Only the secure
-- buttons can start a search. The normal finder never runs /who on retry.
local ns = select(2, ...).GroupFinder.Private
local W, L, Here = ns.Widgets, ns.L, ns.Here
local UI = {}
ns.HereUI = UI
local panel, occupied, window, status, prev, nextPage, again
local rows, page, count = {}, 1, 6
local states = {
	asked = L["pending"], requested = L["requested"], accepted = L["accepted"],
	declined = L["declined"], invited = L["invited"], queued = L["waiting for room"],
}

local function row(parent, i)
	local r = W.PlayerRow(parent)
	r:SetPoint("TOPLEFT", W.PAD, -58 - (i - 1) * W.ROW_H)
	r:SetScript("OnEnter", nil) -- these players have no known shared quests
	r.whisper.psTip = function() return r.entry and Here.AskText(r.entry) or L["Ask"] end
	r.whisper:SetScript("OnClick", function() if r.entry then Here.Ask(r.entry) end end)
	r.invite:SetScript("OnClick", function() if r.entry then Here.Invite(r.entry) end end)
	return r
end

local function statusText(e)
	local state = states[Here.State(e)]
	if state then return state end
	if not e.listed then return "" end -- /who does not say whether someone is in a party.
	if e.size == 0 then return L["Solo"] end
	local color = e.full and W.Hex("warning", "fffabf4d") or W.Hex("success", "ff6bd999")
	return color .. e.size .. "/" .. ns.Group.MAX_PARTY .. "|r"
end

local function refresh()
	if not (window and window:IsShown()) then return end
	local list, missing = Here.List(), Here.Missing()
	local quest = Here.Quests()[1]
	Here.Rank(quest)
	local pages = math.max(1, math.ceil(#list / count))
	page = math.min(page, pages)
	prev:SetEnabled(page > 1)
	nextPage:SetEnabled(page < pages)
	local label
	if not missing then label = L["Search unavailable."]
	elseif not quest and #list > 0 then label = L["Select an open quest to ask or invite."]
	elseif Here.Searching() then label = L["Searching…"]
	elseif missing == 0 then label = string.format(L["%d found"], #list)
	elseif #list > 0 then label = string.format(L["%d found (partial)"], #list)
	else label = L["Search incomplete."] end
	status:SetText(string.format("%s  ·  %s  ·  %d/%d", Here.Zone() or "", label, page, pages))
	for i, r in ipairs(rows) do
		local e = list[(page - 1) * count + i]
		r:SetShown(e ~= nil)
		r.entry = e
		if e then
			W.PlayerName(r, e)
			r.dist:SetText(statusText(e))
			local source = e.listed and L["Group Finder"] or "/who"
			r.info:SetText(W.Dim() .. source .. (e.low and string.format(L["  ·  needs level %d"], e.low) or "") .. "|r")
			r.invite:SetShown(e.size == 0)
			r.invite:SetEnabled(quest ~= nil and Here.CanInvite(e))
			r.whisper:SetEnabled(quest ~= nil and Here.CanAsk(e))
			r.invite:SetAlpha(r.invite:IsEnabled() and 1 or 0.35)
			r.whisper:SetAlpha(r.whisper:IsEnabled() and 1 or 0.35)
		end
	end
end

-- Try either side, then below the panel. Respect a manual move until close.
local function place()
	if InCombatLockdown() then return end
	window:ClearAllPoints()
	window:SetPoint("TOPLEFT", panel, "TOPRIGHT", 6, 0)
	if not occupied(window) then return end
	window:ClearAllPoints()
	window:SetPoint("TOPRIGHT", panel, "TOPLEFT", -6, 0)
	if not occupied(window) then return end
	window:ClearAllPoints()
	window:SetPoint("TOPLEFT", panel, "BOTTOMLEFT", 0, -6)
	window.moved = occupied(window) -- no free space: leave it to the player
end

local function updateWait()
	local seconds = math.ceil(Here.Cooldown())
	if seconds == again.seconds then return end
	again.seconds = seconds
	again:SetEnabled(seconds == 0)
	again:SetText(seconds > 0 and string.format(L["Search again (%d s)"], seconds) or L["Search again"])
end

local function open()
	if not window then UI.Build() end
	page = 1
	if window:IsShown() then refresh() updateWait() return end
	window.moved = false
	place()
	window:Show()
	window:Raise()
	refresh()
	updateWait()
end

-- As on the rare card, detach the protected overlay before combat so the
-- parent can still move or close. Only the release runs a macro, regardless
-- of ActionButtonUseKeyDown. Never retain one for a later click.
local function overlay(parent, target)
	local button = CreateFrame("Button", nil, UIParent, "SecureActionButtonTemplate")
	button:RegisterForClicks("LeftButtonDown", "LeftButtonUp")
	button:SetScript("PreClick", function(self, _, down)
		if down or InCombatLockdown() or not target:IsVisible() then return end
		if Here.Cooldown() > 0 and window and window:IsShown() then return end
		local macro = Here.Search()
		if macro then
			self:SetAttribute("macrotext", macro)
			self:SetAttribute("type", "macro")
		end
		if ns.Get("enabled") and not ns.Group.SelfBusy() then open() end
	end)
	button:SetScript("PostClick", function(self, _, down)
		if down or InCombatLockdown() then return end
		self:SetAttribute("type", nil)
		self:SetAttribute("macrotext", nil)
	end)
	local function arm()
		if InCombatLockdown() then return end
		button:ClearAllPoints()
		local on = ns.Get("enabled") and parent:IsVisible() and target:IsShown()
		if on then
			button:SetAttribute("useOnKeyDown", false)
			button:SetAllPoints(target)
			button:SetFrameStrata(parent:GetFrameStrata())
			button:SetFrameLevel(target:GetFrameLevel() + 2)
		end
		button:SetShown(on)
	end
	parent:HookScript("OnShow", arm)
	parent:HookScript("OnHide", arm)
	target:HookScript("OnShow", arm)
	target:HookScript("OnHide", arm)
	ns.On("ENABLED", arm)
	ns.RegisterEvent("PLAYER_REGEN_DISABLED", function()
		if not InCombatLockdown() then button:Hide() button:ClearAllPoints() end
	end)
	ns.RegisterEvent("PLAYER_REGEN_ENABLED", arm)
	arm()
	return button
end

function UI.Build()
	window = W.Window("PSGroupFinderHere", { width = W.WIDTH, height = 100 + count * W.ROW_H, movable = true })
	window:Hide()
	W.Title(window, L["Players here"])
	W.CloseButton(window)
	status = W.Text(window, "small", GameFontHighlightSmall)
	status:SetPoint("TOPLEFT", W.PAD, -34)
	status:SetWidth(W.WIDTH - 2 * W.PAD)
	status:SetJustifyH("LEFT")
	for i = 1, count do rows[i] = row(window, i) end
	prev = W.Button(window, "<", 40, function() page = page - 1 refresh() end)
	prev:SetPoint("BOTTOMLEFT", W.PAD, W.PAD)
	nextPage = W.Button(window, ">", 40, function() page = page + 1 refresh() end)
	nextPage:SetPoint("BOTTOMRIGHT", -W.PAD, W.PAD)
	again = W.Button(window, L["Search again"], W.WIDTH - 2 * W.PAD - 92)
	again:SetPoint("BOTTOM", 0, W.PAD)
	overlay(window, again)
	window:HookScript("OnDragStart", function() window.moved = true end)
	W.EverySecond(window, function()
		updateWait()
		if not window.moved and occupied(window) then place() end
	end)
	window:HookScript("OnHide", function(self) Here.Clear(self:IsShown()) end)
end

function UI.Attach(parent, overlaps)
	panel, occupied = parent, overlaps
	local icon = ns.P.Widgets.IconButton(panel, "search", 20, L["Players here"], nil, 13)
	icon:SetPoint("TOPRIGHT", panel, "TOPRIGHT", -60, -8)
	local button = overlay(panel, icon)
	ns.UI.HereButton = function() return button end
	W.Tip(button, L["Players here"], L["Search the game's Group Finder and /who for players in your zone. Hover over Ask to preview the whisper."])
	local function enabled(on)
		icon:SetShown(on)
		if not on and window then window:Hide() end
	end
	enabled(ns.Get("enabled"))
	ns.On("ENABLED", enabled)
	panel:HookScript("OnHide", function(self) if window and not self:IsShown() then window:Hide() end end)
	local fallback = W.Button(panel, L["Find players in this zone"], W.WIDTH - 2 * W.PAD)
	fallback:Hide()
	W.Tip(overlay(panel, fallback), L["Players here"],
		L["Players found through the game's Group Finder and /who may be on different quests."]
		.. "\n\n" .. L["The finder's channel is not working: type /polestar finder test to check it."])
	return fallback
end

for _, msg in ipairs({ "HERE", "SETTING", "SESSION", "SELECTION", "POLESTAR_STEP" }) do ns.On(msg, refresh) end
for _, event in ipairs({ "PLAYER_REGEN_ENABLED", "PLAYER_REGEN_DISABLED", "PLAYER_CONTROL_GAINED",
	"PLAYER_CONTROL_LOST", "PLAYER_ALIVE", "PLAYER_DEAD", "PLAYER_LEVEL_UP" }) do ns.RegisterEvent(event, refresh) end

-- Coalesce quest log bursts. Actions always recheck eligibility on click.
local pending
ns.RegisterEvent("QUEST_LOG_UPDATE", function()
	if pending or not window or not window:IsShown() then return end
	pending = true
	ns.After(0.2, function() pending = nil refresh() end)
end)
