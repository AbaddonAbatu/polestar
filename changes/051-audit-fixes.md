---
section: players
---
- Bag marks & Bag Space: never flag quest items for deletion when item data, quality, or spell info is still uncached or conflicts with the bag slot, and stop suggesting deletion for never-accepted grey quests.
- Transit: keep active boat and zeppelin tracking alive across a single slow sample instead of dropping immediately.
- Guide tabs: an error in one background tab no longer stalls evaluation of the remaining queued tabs.
- Group Finder: match Forever first-and-surname party members directly before falling back to `UnitIsUnit`, and sync new Group Finder strings across all 10 locales.
- Item names: avoid leaving `ITEM_DATA_LOAD_RESULT` registered indefinitely when a cached item has an unreadable name or the request API is unavailable.
