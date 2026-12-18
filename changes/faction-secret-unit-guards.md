---
section: players
---

- Dungeons, Maps/MobMarkers, and Core/KindCraft: read the player's faction through `Compat.GetPlayerFaction` instead of raw `UnitFactionGroup("player")` calls so secret values never reach faction comparisons or lookups.
