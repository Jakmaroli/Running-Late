# Running Late

A Forge app for Jira (Custom UI, React, TypeScript): a live run-of-show for
event teams. It opens as a Jira global page.

## What works today

- **Timeline by location.** One row per room, hour ticks and a "now" line,
  all in the event's timezone. Live, done and fixed items are styled
  differently. Items that moved show how far (`+20 min`), and items that were
  shortened show by how much (`−10 min`).
- **Item details.** Select an item to see its current and planned times,
  owner, location and dependencies, and mark it **live** or **done**.
- **Minutes behind plan.** The largest amount any item now ends later than
  originally planned.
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
"reload" message. Saves are serialised with a short-lived lock key. The
backend already stores an undo snapshot on each delay it applies, and can
restore it if nothing else changed since, but there are no buttons for
applying a delay or undoing yet. The resolver validates every request.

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
