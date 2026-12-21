'use strict';
// Atlas layout: Journey "foot" chip times and total must apply fonts via
// SetFont rather than passing semibold()'s font file path to SetFontObject (#6909).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

test('Atlas Journey foot chips never pass a font file path to SetFontObject (#6909)', () => {
	const out = runAddon({
		stubs: ['stub_world.lua', 'stub_ui.lua'],
		addons: ['Polestar', 'Polestar_Skins'],
		before: `
			if GameFontNormalSmall == nil then GameFontNormalSmall = { font = { "Fonts\\\\FRIZQT__.TTF", 10, "" } } end
		`,
		script: `Polestar.UI.LoadOptions()
			uistub.install()
			stub.login()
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
			Polestar.Set("nav.journeySteps", true)
			Polestar.Set("guideWindow.journeyStyle", "foot")
			Polestar.Set("ui.skin", "atlas")
			Polestar.Theme.SetLayout("atlas")
			local UI = Polestar.UI
			local f = UI.GuideWindowPreview(UIParent)
			f:SetSize(420, 600)
			f:Layout(420, 600)
			stub.advance(1.2)
			local G = f.Scene.Copy
			local function findChips(frame, depth)
				if not frame or depth > 4 then return nil end
				if rawget(frame, "total") and rawget(frame, "chips") then return frame end
				if frame.GetChildren then
					for _, child in ipairs({ frame:GetChildren() }) do
						local hit = findChips(child, depth + 1)
						if hit then return hit end
					end
				end
				return nil
			end
			local chips = findChips(G, 0)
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
