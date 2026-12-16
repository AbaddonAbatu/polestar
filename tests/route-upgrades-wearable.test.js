'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

test('route upgrades can limit both scopes to currently wearable items without changing the route list', () => {
  const [result] = runAddon({ addons: ['Polestar'], stubs: ['stub_world.lua', 'stub_ui.lua'], script: `
    uistub.install()
    stub.login()
    local ns = Polestar
    local level = 20
    ns.Compat.GetPlayerInfo = function() return { level = level } end
    local function item(id, minLevel)
      return { item = id, name = "Item " .. id, minLevel = minLevel, delta = 1 }
    end
    local reach = { item(1, 20), item(2, 21), item(3, nil) }
    local all = { reach[1], reach[2], reach[3], item(4, 40) }
    ns.Gear.RouteUpgrades = function(showAll)
      return showAll and all or reach, { total = 4, reach = 3 }
    end
    SlashCmdList.POLESTAR("upgrades")
    local frame = PolestarUpgrades
    local function rows()
      local ids = {}
      for _, row in ipairs(frame.rows) do
        if row:IsShown() then ids[#ids + 1] = row.psUpgrade.item end
      end
      return table.concat(ids, ",")
    end
    local initial = rows()
    frame.Wearable:GetScript("OnClick")(frame.Wearable)
    local filtered = rows()
    frame.Switch:GetScript("OnClick")(frame.Switch)
    local full = rows()
    level = 21
    ns.Fire("GEAR_UPDATED")
    local levelUp = rows()
    frame.Wearable:GetScript("OnClick")(frame.Wearable)
    emit({ initial = initial, filtered = filtered, full = full, levelUp = levelUp,
      allLevels = rows(), cacheIntact = #reach == 3 and #all == 4 })
  ` }).emitted;
  assert.deepEqual(result, {
    initial: '1,2,3', filtered: '1', full: '1', levelUp: '1,2',
    allLevels: '1,2,3,4', cacheIntact: true,
  });
});
