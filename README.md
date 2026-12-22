# Running Late

A Forge app for Jira (Custom UI, React, TypeScript): a live run-of-show for
event teams. It opens as a Jira global page.

## What works today

- **Timeline by location.** One row per room, hour ticks and a "now" line,
  all in the event's timezone. Live, done and fixed items are styled
  differently. Items that moved show how far (`+20 min`), and items that were
  shortened show by how much (`−10 min`).
- **Item details.** Select an item to see its current and planned times,
  owner, location and dependencies, and mark it **live** or **done**. If
  another item is still live in the same location, you're asked whether to
  mark that one done in the same save.
- **Running late.** Pick +5, +10, +20 or a custom number of minutes. A
  preview shows dashed outlines at the new times on the timeline and an
  impact panel; nothing is saved until **Apply**. The server recomputes the
  result from the stored event before saving. After Apply, items slide to
  their new places (no motion with `prefers-reduced-motion`).
- **Impact panel**, in this order: fixed times that will be missed and by how
  many minutes, people to tell (one short copyable message each, with old
  time, new time and location; if copying is blocked the text is shown
  selected), then breaks that were shortened.
- **Undo last change** restores the event exactly as it was before the last
  Apply, as long as nothing else was saved since.
- **"X min behind plan"** at the top: the largest amount any item now ends
  later than originally planned.
- **Errors.** Loading, save failures and "someone else changed this event"
  conflicts each show a message with a way to recover (Try again / Reload).
- **Missed fixed items.** A warning lists fixed items that can no longer start
  on time, with the reason. Later times assume they start on time.
- **Sample event.** "Load sample event" creates a 24-hour college hackathon
  (14 items, 3 rooms, 2 fixed items, flexible breaks) relative to the current
  time: one item is live, earlier ones are done. "Reset sample" replaces it
  with a fresh copy.

## Replan engine

`src/engine` is pure TypeScript with no Forge imports. `replan(event, itemId,
delayMin)` returns new times, the minutes each flexible item absorbed by
shrinking, the fixed items that would be missed (with minutes and reason) and
the people to notify. Rules:

1. Delay travels only through dependencies and shared locations (room order
   comes from the original plan).
2. Idle gaps absorb delay first, then flexible items shrink down to
   `minDurationMin`.
3. Fixed items never move; if one can't be reached in time it is reported as
   a conflict.
4. Done items, and other items already live, never change.
5. Dependency cycles are rejected with an error that names the loop.

## Storage

Events are stored with Forge KVS (`storage:app` scope). Each item keeps its
original start and duration next to its current ones. Every save increases
the event's `version`; a save based on an older version is rejected with a
"reload" message. Saves are serialised with a short-lived lock key. A
snapshot is stored before each Apply for Undo. The resolver validates every
request.

Not built yet: Jira issue comments.

## Develop

```sh
npm install
npm --prefix static/app install
npm run check          # backend type check, unit tests, UI type check
npm run build:ui       # builds static/app/build, required before deploy
forge lint
forge deploy -e development
```

Requires Node.js 22.23.4+, 24.22.1+ or 26.12.1+ (Forge CLI requirement).
