---
section: players
---
- Fixed a crash in customized leveling guides when a collect step pointed to a later direct or repeatable turn-in whose step number shifted, which could stall progress updates or show the guide as complete early (#6864, #6903).
- Isolated background guide tab updates so an error on another open tab can no longer freeze auto-advancing or hijack the active guide tab.
