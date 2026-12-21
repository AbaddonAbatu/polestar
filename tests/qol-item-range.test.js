'use strict';
// The client blocks item range checks in combat, on friendly targets too (#871, #1198).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const FILES = { name: 'Polestar', files: ['Core/Init.lua', 'Core/Compat.lua', 'Theme/Theme.xml', 'QoL/QoL.xml'] };

test('item range: no check in combat on any target; still checked out of combat', () => {
	const out = runAddon({ stubs: ['stub_qol.lua'], addons: [FILES], login: true, script: `
		local C, q = Polestar.QoL.Client, stub.qol
		q.inRange = false
		q.target = { name = "Wolf", hostile = true }
		emit({ C.ItemInRange(5185) })
		q.combat(true)
		emit({ pcall(C.ItemInRange, 5185) })
		q.target = { name = "Ally", friend = true }
		emit({ pcall(C.ItemInRange, 5185) })
		q.combat(false)
		emit({ C.ItemInRange(5185) })
	` }).emitted;
	assert.deepEqual(out, [[false], [true], [true], [false]]);
});

test('QoL Client.ItemInRange and Social helpers treat secret UnitExists, UnitAffectingCombat, and invite role flags safely', () => {
	const [out] = runAddon({ stubs: ['stub_qol.lua'], addons: [FILES], login: true, script: `
		local C, S, q = Polestar.QoL.Client, Polestar.QoL.Social, stub.qol
		local function boom() error("secret touched") end
		local SECRET = setmetatable({}, { __eq = boom, __lt = boom, __le = boom, __index = boom, __tostring = function() return "secret" end })
		local baseIsSecret = issecretvalue
		function issecretvalue(v) return rawequal(v, SECRET) or (baseIsSecret and baseIsSecret(v)) end

		local origUnitExists = UnitExists
		UnitExists = function() return SECRET end
		local rangeNil = C.ItemInRange(5185) == nil
		UnitExists = function() return 1 end
		q.inRange = false
		local rangeOne = C.ItemInRange(5185)
		UnitExists = origUnitExists

		Polestar.Set("qol.acceptResurrect", true)
		local origCombat = UnitAffectingCombat
		UnitAffectingCombat = function() return SECRET end
		local okRes = S.TakeResurrect("Priest")
		UnitAffectingCombat = function() return 1 end
		local combatOne = S.TakeResurrect("Priest")
		UnitAffectingCombat = origCombat

		Polestar.Set("qol.declinePartyStrangers", true)
		q.calls = {}
		S.OnPartyInvite(nil, "Stranger", SECRET, false, false, nil, nil, "Player-1-Z")
		local declined = false
		for _, c in ipairs(q.calls) do if c[1] == "DeclineGroup" then declined = true end end
		q.calls = {}
		S.OnPartyInvite(nil, "Stranger", 1, false, false, nil, nil, "Player-1-Z")
		local declinedOne = false
		for _, c in ipairs(q.calls) do if c[1] == "DeclineGroup" then declinedOne = true end end

		issecretvalue = baseIsSecret
		emit({ rangeNil = rangeNil, rangeOne = rangeOne, okRes = okRes, combatOne = combatOne, declined = declined, declinedOne = declinedOne })
	` }).emitted;
	assert.deepEqual(out, { rangeNil: true, rangeOne: false, okRes: true, combatOne: false, declined: true, declinedOne: true });
});
