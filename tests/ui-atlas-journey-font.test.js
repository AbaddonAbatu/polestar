'use strict';
// Atlas layout: Journey "foot" chip times and total must apply fonts via
// SetFont rather than passing semibold()'s font file path to SetFontObject (#6909).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const LEGS = `
local LEGS = {
	{ kind = "walk", label = "Walk to pier", seconds = 30, rest = 60, yards = 200,
		from = { c = 0, wx = 0, wy = 0 }, to = { c = 0, wx = 200, wy = 0 } },
	{ kind = "boat", label = "Take the boat", rideLabel = "Riding", seconds = 60, wait = 30, ride = 30, rest = 0, yards = 1000,
		transport = { id = "b1" }, side = "a", from = { c = 0, wx = 200, wy = 0 }, to = { c = 1, wx = -200, wy = 0 } },
}
Polestar.Nav.GetRoute = function() return LEGS, 1 end
Polestar.Nav.travel = { Active = function() return true end, Progress = function() return 25, 180 end }
`;

test('Atlas Journey foot chips never pass a font file path to SetFontObject (#6909)', () => {
	const out = runAddon({
		stubs: ['stub_world.lua', 'stub_ui.lua'],
		saved: {
			Polestar: 'PolestarDB = { settings = { ui = { skin = "atlas", layout = "atlas", shown = true }, nav = { journeySteps = true, journeyOpen = false }, guideWindow = { journeyStyle = "foot" } } }',
		},
		addons: ['Polestar', 'Polestar_Skins'],
		script: `
			local badFontObject = {}
			local Methods = stub.Methods
			assert(type(Methods) == "table" and type(Methods.SetFontObject) == "function", "expected stub.Methods.SetFontObject")
			local origSetFontObject = Methods.SetFontObject
			Methods.SetFontObject = function(self, obj)
				if type(obj) == "string" and (obj:find("[/\\\\]") or obj:lower():find("%.ttf") or _G[obj] == nil) then
					badFontObject[#badFontObject + 1] = obj
					error("FontString:SetFontObject(): Couldn't find font named " .. obj, 2)
				end
				return origSetFontObject(self, obj)
			end
			uistub.install()
			stub.login()
			if not Polestar.Theme.LayoutId() then Polestar.Theme.SetLayout("atlas") end
			uistub.setGuide("forever/alliance/human/01-elwynn-forest", 2)
			${LEGS}
			Polestar.Fire("ROUTE_CHANGED", LEGS)
			Polestar.UI.GuideFrame.Render()
			stub.advance(0.2)

			local function findChips(frame, depth)
				if not frame or depth > 5 then return nil end
				if rawget(frame, "total") and rawget(frame, "chips") then return frame end
				if frame.GetChildren then
					for _, child in ipairs({ frame:GetChildren() }) do
						local hit = findChips(child, depth + 1)
						if hit then return hit end
					end
				end
				return nil
			end
			local chips = findChips(Polestar.UI.GuideFrame.frame, 0)
			local tickOk, tickErr = true, nil
			if chips and chips:GetScript("OnUpdate") then
				tickOk, tickErr = pcall(chips:GetScript("OnUpdate"), chips, 1.1)
			end
			local totalText = chips and chips.total and chips.total:GetText() or ""
			local chipCount = chips and #chips.chips or 0
			emit({
				badCount = #badFontObject,
				layout = Polestar.Theme.LayoutId(),
				hasChips = chips ~= nil,
				chipsShown = chips ~= nil and chips:IsShown(),
				chipCount = chipCount,
				hasTotalText = totalText ~= "",
				tickOk = tickOk,
				tickErr = tickErr,
			})`,
	}).emitted[0];

	assert.equal(out.badCount, 0, 'SetFontObject must never receive a font file path');
	assert.equal(out.layout, 'atlas', 'Atlas layout remains active');
	assert.equal(out.hasChips && out.chipsShown, true, 'Journey foot chips frame is created and shown');
	assert.ok(out.chipCount >= 1, 'Journey foot renders leg chips');
	assert.equal(out.hasTotalText, true, 'Journey foot sets total time text');
	assert.equal(out.tickOk, true, out.tickErr || 'Journey foot OnUpdate succeeds cleanly');
});
