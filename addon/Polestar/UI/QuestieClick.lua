-- Optional click on a quest in Questie's tracker (Options > Integrations,
-- off by default): the click sends the quest to Polestar. A normal guide that
-- still has a step for it (pick-up, objective or turn-in, at or after the
-- step in view) goes to that step, as a click on the step list does
-- (Engine.Goto); otherwise Free mode is turned on (never off) and the quest
-- is pinned first. A quest Polestar cannot place says so in chat.
-- HookScript post-hooks on Questie's own rows only, never on a Blizzard
-- secure function and never a replacement: Questie's own click still runs
-- first, and nothing here is a protected call, so it works in combat.
-- Nothing is hooked while the setting is Off or Questie is not loaded.
local ADDON, ns = ...
local L = ns.L
local Integration = {}
ns.QuestieClick = Integration

local KEY = "routePlan.questieClick"
ns.RegisterDefaults("routePlan", { questieClick = "off" })

local pool
local hooked = setmetatable({}, { __mode = "k" })

local function active()
	if ns.LiteMode and ns.LiteMode() then return false end
	local mode = ns.Get(KEY)
	return mode == "left" or mode == "ctrl" or mode == "alt"
end

-- Exactly the chosen modifier: "left" takes none (Questie's shift and ctrl
-- clicks are its own shortcuts), "ctrl" and "alt" take that one alone.
local function modifiersMatch(mode)
	local ctrl, alt = IsControlKeyDown() and true or false, IsAltKeyDown() and true or false
	if IsShiftKeyDown() then return false end
	if mode == "ctrl" then return ctrl and not alt end
	if mode == "alt" then return alt and not ctrl end
	return not ctrl and not alt
end

-- The first step of the guide in the active tab, from the one in view on,
-- that still has something to do for quest q: -> step | nil. Free mode's
-- own guide is left to the pin below.
local function stepFor(q)
	local E, F = ns.Engine, ns.Free
	local guide = E and E.GetGuide and E.GetGuide()
	local from = guide and E.GetStepIndex and E.GetStepIndex()
	if not from or (F and F.IsGuide and F.IsGuide(guide.id)) then return nil end
	for s = from, #guide.steps do
		local step = guide.steps[s]
		if E.Applies(s) and (s == from or not E.StepPasses(s)) then
			for g, goal in ipairs(step.goals) do
				if goal.quest == q and E.Applies(s, g) then return s end
			end
		end
	end
	return nil
end

-- Sends quest q to Polestar -> "step" | "free" | "unplaced" | "unavailable"
function Integration.Go(q)
	local s = stepFor(q)
	if s then
		ns.Engine.Goto(s)
		return "step"
	end
	local F = ns.Free
	-- Free mode plans the quests in the log and no others.
	if not ns.Compat.IsOnQuest(q) then
		ns.Print(L["Polestar can't place that quest."])
		return "unplaced"
	end
	local ok, why = F.Load()
	if ok then ok, why = F.Start() end
	if not ok then
		F.Say(why)
		return "unavailable"
	end
	F.Pin(q, true)
	return "free"
end

local function onClick(line, button)
	if button ~= "LeftButton" or not active() or not modifiersMatch(ns.Get(KEY)) then return end
	-- A quest's title row and its objective rows alike (onClickMode "quest");
	-- an achievement's rows carry an id of their own and take no part.
	local quest = line.Quest
	if line.onClickMode ~= "quest" or type(quest) ~= "table" or type(quest.Id) ~= "number" then return end
	Integration.Go(quest.Id)
end

-- The row's click hook: the one live token is the one that acts, so a hook
-- that survived a newer one (or a row hooked twice) never sends a click twice.
local function attach(line)
	local token = {}
	hooked[line] = token
	line:HookScript("OnClick", ns.Hook("hook OnClick QuestieClick", function(self, button)
		if hooked[self] == token then onClick(self, button) end
	end))
end

-- Questie pools its rows and gives them other quests, so the quest is read at
-- the click, never kept here. Every redraw sets a row's click again
-- (line:SetOnClick -> SetScript), and SetScript drops the hooks on a script:
-- the row's SetOnClick is hooked too, to put ours back after each one.
local function hook(line)
	if type(line) ~= "table" or hooked[line] or type(line.HookScript) ~= "function" then return end
	attach(line)
	if type(line.SetOnClick) == "function" then
		hooksecurefunc(line, "SetOnClick", ns.Hook("hook SetOnClick QuestieClick", function(self, mode)
			if mode == "quest" or mode == "achieve" or mode == "recipe" then attach(self) end
		end))
	end
end

function Integration.Connect()
	if not active() then return false end
	if not (QuestieLoader and QuestieLoader.ImportModule and hooksecurefunc) then return false end
	if not pool then
		local ok, p = pcall(QuestieLoader.ImportModule, QuestieLoader, "TrackerLinePool")
		if not ok or type(p) ~= "table" or type(p.GetNextLine) ~= "function" or type(p.GetLine) ~= "function" then return false end
		pool = p
		-- Questie makes its rows once and hands each out through GetNextLine
		-- on every redraw: a row made after this is hooked as it is first used.
		hooksecurefunc(pool, "GetNextLine", ns.Hook("hook GetNextLine QuestieClick", function()
			if type(pool.GetCurrentLine) == "function" then hook(pool.GetCurrentLine()) end
		end))
	end
	-- Rows made before: Questie's whole pool is 250.
	for i = 1, 500 do
		local line = pool.GetLine(i)
		if not line then break end
		hook(line)
	end
	return true
end

ns.On("SETTING_CHANGED", function(path)
	if path == KEY or path == "routePlan" or path == "" then Integration.Connect() end
end)
ns.RegisterEvent("ADDON_LOADED", function(_, name)
	if name == "Questie" then Integration.Connect() end
end)
ns.OnLogin(Integration.Connect)
