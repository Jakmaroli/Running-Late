# Running Late

A Forge app for Jira (Custom UI, React, TypeScript): a live run-of-show for
event teams. It opens as a Jira global page.

## Install

[Install Running Late on your Jira site](https://developer.atlassian.com/console/install/f1669581-2fdf-42d2-bae6-1f7dac3bcced?signature=AYABeLh%2F%2F7IXYCZNUoSZaYB51VcAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBnE6NFW3OKv%2FMjcMs9lP0EAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDOCPavY1rxt3KqbShwIBEIA7YfOFpCfr3jC3AAWsk3vcGISRJppzjFqibp4IeMiS4nNa7YECYrzTCQSFK2P0RGC%2BtpdrewCCNOEeXM4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHLwl2ASsMgrSy%2FBGywKDxjAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMg25rwSUzSn34ZLHKAgEQgDtI%2BWdJDv5brei4ci8zApQ6ThRD0dMHsbvLsdAy1LAVjhDDCYpbWYDcVV9F5mRX5Zzhd2aLRPxTg9pRwQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAeEansp1eS%2F70EHTZyoCQjgAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAy1ab07XG4lPLEg2zUCARCAOx7bE4wpEmdMbKxLEPnSPm4emhbCz9URHFcjYgemxVSiZNbVrug%2BxAD1mZ5sAdxLTFlB42DLyePqBKEwAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEOg3q4G5Wk1viat2MaNPO7%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLs9oCOcl7qrs0AQ1JWfPPwe0M5jVOsee8N4N9eF0UIv06lvz%2FjhsLtEvfXWglQm4TMmc0Kcmlx7Hw1GlqGcSWQRrY%3D&product=jira)

You need to be a Jira site admin. After installing, open Jira, then Apps, then Running Late, and load the sample event.

## What works today

- **Timeline by location.** One row per room, with hour ticks (240 px per
  hour) and a "now" line, all in the event's timezone. The page opens scrolled
  so "now" is near the left. Items of 20 minutes or more show their name
  (wrapped to two lines) with the time and badges below; badges are shown whole
  or not at all, and shorter items show a one-line name with details in the
  tooltip. The "now" line runs behind the items and its label sits in the axis,
  so it never covers text. Live, done and fixed items are styled differently,
  and items that moved show how far.
- **New event / Edit event.** Create your own event (name, date, timezone and a
  table of rows: title, start, minutes, shortest minutes, location, owner,
  fixed time, depends on, optional Jira issue key) from the empty state or the
  header, and edit it later. Rows can be added, edited and deleted. Every rule
  is checked on the server; problems show beside the row they belong to. You
  are warned, and asked to confirm, before a new event replaces the current
  one. When editing, items you leave alone keep their status and history;
  changing an item's start or minutes makes the new values that item's plan.
  The timezone can't be changed once the event exists.
- **Status board** above the timeline: how the day stands (on plan, or N min behind), what is on now and
  when it ends, what is next, and the next fixed time. **Running late?** opens the live item.
- **Rescue.** When a delay makes a fixed time miss, the page offers up to three fixes (move an item to a
  free room, cut an item short, or run it after the fixed item), each with a small before-and-after
  sketch and what it costs. Every option is checked against the whole plan (rooms, dependencies, other
  fixed times) before it is offered, and the server re-checks it before saving. **Use this fix** saves
  it, shows the message to send the owner, comments on the item's Jira issue if it has one, and can be
  undone.
- **Room status** on each row (in use until / free until), and a lock on fixed-time cards.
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

## Jira comments

When you **Apply** a delay, Running Late comments on the Jira issue linked to each
item that moved, ended later, or has a fixed time now at risk: the old time,
the new time and the reason (one comment per issue, even if several items share
it). The preview lists the issues that will be commented on. Comments are posted
as the person who clicked Apply, so Jira's own *Add comments* permission decides
whether it works. If a comment fails (no permission, issue not found, Jira
unreachable), the new plan is still saved and the page says which issue failed and
why. At most 20 issues are commented on per Apply. **Undo does not post a
correcting comment.**

The only scope used for this is the classic `write:jira-work`: the granular
alternative for the same call needs about eight beta scopes. It also lets an app
create and edit issues, but the app only ever adds comments.

## Rovo agent (development only, not yet verified in Rovo)

A small Rovo agent, **Running Late**, with two read-only actions that reuse the same engine:
`get-event-status` (what is live, minutes behind plan, fixed times at risk) and `what-if-late` (an item and
minutes in; effect and rescue options out). Both are declared as `GET` actions, the code reads storage through
a handle that has no write method, and tests prove it saves nothing. It needs no new permission.
Whether it appears and answers in Rovo on a given site has to be checked on that site.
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
