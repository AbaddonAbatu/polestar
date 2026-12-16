'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const FILES = { name: 'Polestar', files: ['Core/Init.lua','Core/Compat.lua','Theme/Theme.xml','QoL/QoL.xml'] };
const SETUP = `
  local q, S = stub.qol, Polestar.QoL.Spells
  local best, cursor = 1, nil
  local bar = { { "spell", 100 }, { "macro", 9 }, { "item", 18875 } }
  local cards = {}
  C_ActionBar = nil
  HasAction = function(slot) return bar[slot] ~= nil end
  GetActionInfo = function(slot) local b=bar[slot]; if b then return b[1],b[2] end end
  S.RankOf = function(id) return id == 100 and 1 or 2 end
  Polestar.QoL.Client.SpellName = function() return "Corruption" end
  S.BookBest = function() return {Corruption={id=best==1 and 100 or 101,rank=best}} end
  C_Spell = nil
  PickupSpell = function(id) cursor=id end
  GetCursorInfo = function() return cursor and "spell" or nil end
  PlaceAction = function(slot) local old=bar[slot][2]; bar[slot]={"spell",cursor};cursor=old end
  ClearCursor = function() cursor=nil end
  Polestar.On("OLD_RANKS", function(n) if n then cards[#cards+1]=n end end)
  local function open() stub.fire("TRAINER_SHOW") end
  local function learn() best=2; stub.fire("LEARNED_SPELL_IN_TAB"); stub.fire("SPELLS_CHANGED") end
  local function close() stub.fire("TRAINER_CLOSED") end
  local function tick() stub.advance(2) end
  stub.advance(7)
`;
function run(script) {
  return runAddon({stubs:['stub_qol.lua'],addons:[FILES],login:true,script:SETUP+script}).emitted;
}
test('trainer bursts show one notice after closing and never touch action buttons unprompted', () => {
  assert.deepEqual(run(`
    open();learn();tick();emit(#cards);emit(bar[1][2])
    close();tick();emit(#cards);emit(cards[1].spells[1].bestId);emit(bar[1][2])
    stub.fire("SPELLS_CHANGED");tick();emit(#cards)
    S.Upgrade();emit(bar[1][2]);emit(bar[2][2]);emit(bar[3][2])
  `),[0,100,1,101,100,1,101,9,18875]);
});
test('trainer close in combat waits; reopening before the timer also waits', () => {
  assert.deepEqual(run(`
    open();learn();q.combat(true);close();tick();emit(#cards)
    q.combat(false);open();tick();emit(#cards)
    close();tick();emit(#cards);emit(bar[1][2])
  `),[0,0,1,100]);
});
test('ordinary learning remains automatic; /polestar ranks rescans and respects downranking', () => {
  assert.deepEqual(run(`
    learn();tick();emit(#cards)
    SlashCmdList.POLESTAR("ranks");emit(#cards)
    S.Keep(100); SlashCmdList.POLESTAR("ranks");emit(#cards);emit(bar[1][2])
  `),[1,2,2,100]);
});
test('switching the native setting off suppresses a pending trainer prompt', () => {
  assert.deepEqual(run(`
    open();learn();Polestar.Set("qol.oldRanks",false);close();tick();emit(#cards)
    SlashCmdList.POLESTAR("ranks");emit(#cards)
    Polestar.Set("qol.oldRanks",true);SlashCmdList.POLESTAR("ranks");emit(#cards)
  `),[0,0,1]);
});
