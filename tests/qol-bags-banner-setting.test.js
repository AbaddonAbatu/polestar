'use strict';
// QoL/Space.lua: qol.bagsBanner controls whether the guide window shows the
// bags-full alert while still keeping Space.Low() and the bag button active (#7061).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const FILES = { name: 'Polestar', files: ['Core/Init.lua', 'Core/Compat.lua', 'Theme/Theme.xml', 'QoL/QoL.xml'] };

test('qol.bagsBanner hides Space.Banner() while keeping Space.Low() and firing BAG_SPACE on toggle (#7061)', () => {
	const [out] = runAddon({
		stubs: ['stub_qol.lua'],
		addons: [FILES],
		login: true,
		script: `
			local q, Q, S = stub.qol, Polestar.QoL, Polestar.QoL.Space
			q.bags[0].size = 10
			for slot = 1, 9 do q.addItem(0, slot, 100 + slot) end -- 1 free <= 2 threshold
			Q.CurrentStep = function()
				return { goals = { { done = false } } }, { { t = "collect" } }
			end
			Q.Open = function(gv) return not gv.done end
			S.Refresh(); stub.runTimers()
			local fired = 0
			Polestar.On("BAG_SPACE", function(isQuiet)
				if not isQuiet then fired = fired + 1 end
			end)
			local bannerOn = S.Banner() ~= nil
			local lowOn = S.Low()
			Polestar.Set("qol.bagsBanner", false)
			stub.runTimers()
			local bannerOff = S.Banner() ~= nil
			local lowOff = S.Low()
			Polestar.Set("qol.bagsBanner", true)
			stub.runTimers()
			local bannerBack = S.Banner() ~= nil
			emit({
				defaultVal = Polestar.Get("qol.bagsBanner"),
				bannerOn = bannerOn,
				lowOn = lowOn,
				bannerOff = bannerOff,
				lowOff = lowOff,
				bannerBack = bannerBack,
				fired = fired,
			})
		`,
	}).emitted;

	assert.equal(out.defaultVal, true);
	assert.equal(out.bannerOn, true);
	assert.equal(out.lowOn, true);
	assert.equal(out.bannerOff, false);
	assert.equal(out.lowOff, true);
	assert.equal(out.bannerBack, true);
	assert.equal(out.fired, 2);
});
