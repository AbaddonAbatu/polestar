-- Polestar Group Finder: the guide's live step.
--
-- Group Finder searches, matches and replies strictly for the open quests of
-- the live step (Quests.Relevant, Quests.OnStep, Matcher), and opens the panel
-- near their objective (Nearby.lua). Read from the Engine (Engine.GetGuide /
-- GetLiveStep, the step's goals' `quest`) and the Compat layer, kept until the
-- step, the guide or the tabs change, or the quest log does.

local ns = select(2, ...).GroupFinder.Private
local P = ns.P

local stepCache, stepDirty = {}, true

-- A While you're here suggestion the player clicked (the arrow leads to it,
-- Engine.AimedWhileHere) whose quest wants a group (ns.WantsGroup: its goal's
-- group content, its source's rank or its creature's in the Codex), or the
-- quest log's group tag. Counted as
-- the live step's quests are for opening the panel near it (Nearby.lua) and
-- for Find a group (Quests.Relevant), with groupFinder.pickedSuggestion on
-- (on by default, #6839). -> quest id | nil
P.RegisterDefaults("groupFinder", { pickedSuggestion = true })
local PARTY = { elite = true, group = true, dungeon = true, raid = true }
-- The Codex's kind of quest (Lookup/Codex.lua, its K field) that wants a group: quest 3372 in the Slag Pit, an
-- object among elites, is "group-elite" there, though neither the game's log nor its goal says so (in game,
-- 2026-12-21).
local CODEX_GROUP = { ["group-elite"] = true, dungeon = true, raid = true }
local function codexKind(id)
	local C = P.Codex
	local ok, rec = pcall(function() return C and C.Quest and C.Quest(id) end)
	return ok and type(rec) == "table" and rec.kind or nil
end
-- ns.pickedWhy: why the last look found none, or "ok <id>" (the finder's
-- debug says it, Nearby.lua).
-- Whether quest `id` (its suggestion's goal `goal`) wants a group: the goal (ns.WantsGroup), the quest log's
-- group tag, or the Codex's kind. For the clicked suggestion (below) and every suggestion row's group button
-- (Quests/GroupFinder.lua, GroupFinder.SuggestionWanted).
function ns.QuestWantsGroup(id, goal)
	return (ns.WantsGroup(goal) or (ns.Quests and ns.Quests.Kind(id) == "g") or CODEX_GROUP[codexKind(id)]) and true or false
end

function ns.PickedSuggestionQuest()
	if ns.Get("pickedSuggestion") == false then ns.pickedWhy = "setting off" return nil end
	local E, C = P.Engine, P.Compat
	-- Both values: "E and f()" would keep only the first.
	local view, goal
	if E and E.AimedWhileHere then view, goal = E.AimedWhileHere() end
	if not view then ns.pickedWhy = "no suggestion clicked (or it went)" return nil end
	local id = tonumber(view.quest)
	if not id then ns.pickedWhy = "the suggestion has no quest" return nil end
	if not (C and C.IsOnQuest(id)) then ns.pickedWhy = "quest " .. id .. " not in the log" return nil end
	if C.IsQuestReadyForTurnIn(id) then ns.pickedWhy = "quest " .. id .. " ready to hand in" return nil end
	if not ns.QuestWantsGroup(id, goal) then
		local src = type(goal) == "table" and goal.source
		ns.pickedWhy = string.format("quest %d wants no group (codex kind %s; party %s, source %s rank %s enemy %s, from %s rank %s id %s, npc %s, codex %s)", id,
			tostring(codexKind(id) or "solo"),
			tostring(type(goal) == "table" and type(goal.party) == "table" and goal.party.kind), tostring(type(src) == "table" and src.name),
			tostring(type(src) == "table" and src.rank), tostring(type(src) == "table" and src.enemy),
			tostring(type(goal) == "table" and goal.from), tostring(type(goal) == "table" and goal.fromRank), tostring(type(goal) == "table" and goal.fromId),
			tostring(type(goal) == "table" and goal.npc),
			tostring(P.Codex and P.Codex.IsLoaded and P.Codex.IsLoaded()))
		return nil
	end
	ns.pickedWhy = "ok " .. id
	return id
end

-- Whether a goal wants a group: its group content (`party`), the rank of the
-- enemy an item drops from (`source`, or `fromRank` on Free mode's goals:
-- elite, rare elite or boss, as the line says "Kill Overseer Maltorius
-- (elite)"), or its creature (`npc`, `fromId`) an elite or a boss in the Codex.
local GROUP_RANK = { [1] = true, [2] = true, [3] = true }
function ns.WantsGroup(goal)
	if type(goal) ~= "table" then return false end
	local p = goal.party
	if type(p) == "table" and PARTY[p.kind] and not (p.kind == "elite" and p.near) then return true end
	local src = goal.source
	if type(src) == "table" and src.enemy and GROUP_RANK[src.rank] then return true end
	-- Free mode's and the Codex's goals: the item's dropper as `from`, `fromRank`, `fromId`.
	if (goal.fromKind or "npc") == "npc" and GROUP_RANK[goal.fromRank] then return true end
	local npc = tonumber(goal.npc) or (type(src) == "table" and tonumber(src.id)) or ((goal.fromKind or "npc") == "npc" and tonumber(goal.fromId)) or nil
	local C = P.Codex
	local rec = npc and C and C.Npc and C.Npc(npc)
	return rec and (rec.elite or rec.boss) and true or false
end
local PRE_ACCEPT_VERBS = { accept = true, complete = true, kill = true, collect = true }

local function isEscort(goal, id, E)
	if goal.escort == true then return true end
	if E.EscortQuest and E.EscortQuest(id) then return true end
	return P.EscortQuests and P.EscortQuests.IsEscort and P.EscortQuests.IsEscort(id) or false
end

local function isCompleted(id, C)
	if C and C.IsQuestCompleted and C.IsQuestCompleted(id) then return true end
	if C_QuestLog and C_QuestLog.IsQuestFlaggedCompleted then
		local ok, r = pcall(C_QuestLog.IsQuestFlaggedCompleted, id)
		if ok and r then return true end
	elseif IsQuestFlaggedCompleted then
		local ok, r = pcall(IsQuestFlaggedCompleted, id)
		if ok and r then return true end
	end
	return false
end

-- The open quests of the live step (ids, in the step's order): quests in the
-- log and not ready to hand in (skipping accept/turnin goals), plus open
-- pre-accept escort quests (players must group before accepting, as accepting
-- immediately starts the escort NPC).
function ns.PolestarStepQuests()
	if not stepDirty then return stepCache end
	stepDirty = false
	local out = {}
	local E, C = P.Engine, P.Compat
	local g = E.GetGuide()
	local i = g and E.GetLiveStep()
	local step = i and type(g.steps) == "table" and g.steps[i]
	if type(step) == "table" and type(step.goals) == "table" then
		local seen, view, viewLoaded = {}, nil, false
		for gi, goal in ipairs(step.goals) do
			local t = type(goal) == "table" and goal.t
			local id = type(goal) == "table" and tonumber(goal.quest)
			if id and not seen[id] and t ~= "turnin" then
				local onQuest = C.IsOnQuest(id)
				if onQuest and t ~= "accept" and not C.IsQuestReadyForTurnIn(id) then
					seen[id] = true
					out[#out + 1] = id
				elseif not onQuest and PRE_ACCEPT_VERBS[t] and isEscort(goal, id, E)
					and not isCompleted(id, C) and not C.IsQuestReadyForTurnIn(id)
					and not (E.EscortSkipped and E.EscortSkipped(g, id))
					and not (E.IsQuestSkipped and E.IsQuestSkipped(id)) then
					if not viewLoaded then
						viewLoaded = true
						if E.GetStepView then
							local ok, v = pcall(E.GetStepView, i, true, true)
							view = ok and v or nil
						end
					end
					local vg = view and view.goals and view.goals[gi]
					local st = (vg and vg.status) or goal.status
					if st ~= "done" and st ~= "skipped" and st ~= "na" then
						seen[id] = true
						out[#out + 1] = id
					end
				end
			end
		end
	end
	stepCache = out
	return stepCache
end

local function dirty()
	stepDirty = true
	ns.Fire("POLESTAR_STEP")
end
for _, msg in ipairs({ "STEP_CHANGED", "STEP_UPDATED", "GUIDE_CHANGED", "TABS_CHANGED", "PLAYER_SKIPPED_QUEST", "PLAYER_UNSKIPPED_QUEST" }) do P.On(msg, dirty) end
for _, ev in ipairs({ "QUEST_LOG_UPDATE", "QUEST_ACCEPTED", "QUEST_REMOVED", "QUEST_TURNED_IN" }) do
	ns.RegisterEvent(ev, function() stepDirty = true end)
end
ns.On("POLESTAR_STEP", function() if ns.UI then ns.UI.Refresh() end end)
