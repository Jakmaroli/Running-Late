// Ways to save a fixed item that can no longer start on time. Pure, like the replan engine.
// Every option is applied to a copy of the event and checked against the whole schedule:
// one that leaves the miss in place, causes a new one, double-books a room or breaks a
// dependency is never offered.

import { currentConflicts, formatClock, parseInstant } from './replan';
import type { Conflict, EventItem, RunEvent } from './types';

const MIN = 60_000;
/** Never suggest cutting an item below this, or below half of its current length. */
const SHORTEST_CUT_MIN = 10;
const MAX_OPTIONS = 3;

export type RescueKind = 'move-room' | 'trim' | 'hold';

export interface RescueOption {
  /** Stable for the same event state, so the server can recompute and match it. */
  id: string;
  kind: RescueKind;
  itemId: string;
  /** What to do, e.g. "Move Sponsor tech talk to Cafeteria". */
  title: string;
  /** What it achieves. */
  effect: string;
  /** What you give up. */
  cost: string;
  /** Lower is less disruptive. Used only for ordering. */
  disruption: number;
  ownerName: string;
  /** Ready to send to the owner of the changed item. */
  message: string;
  patch: Partial<Pick<EventItem, 'plannedStart' | 'durationMin' | 'minDurationMin' | 'location' | 'originalStart'>>;
}

export interface Rescue {
  conflict: Conflict;
  options: RescueOption[];
}

const room = (s: string) => (s ?? '').trim().toLowerCase();
const startOf = (i: EventItem) => parseInstant(i.plannedStart, i.title);
const endOf = (i: EventItem) => startOf(i) + i.durationMin * MIN;

export function applyRescueOption(event: RunEvent, option: RescueOption): RunEvent {
  return { ...event, items: event.items.map((i) => (i.id === option.itemId ? { ...i, ...option.patch } : i)) };
}

/** Pairs of items sharing a room at the same time, and dependencies not finished in time. */
function clashes(event: RunEvent): Set<string> {
  const out = new Set<string>();
  const items = event.items.filter((i) => i.status !== 'done');
  for (const a of items) {
    for (const b of items) {
      if (a.id < b.id && room(a.location) && room(a.location) === room(b.location) && startOf(a) < endOf(b) && startOf(b) < endOf(a)) {
        out.add(`room:${a.id}:${b.id}`);
      }
    }
    for (const d of a.dependsOn ?? []) {
      const dep = event.items.find((i) => i.id === d);
      if (dep && endOf(dep) > startOf(a)) out.add(`dep:${d}:${a.id}`);
    }
  }
  return out;
}

function works(event: RunEvent, option: RescueOption, saved: Conflict, before: Conflict[], clashesBefore: Set<string>): boolean {
  const next = applyRescueOption(event, option);
  let after: Conflict[];
  try {
    after = currentConflicts(next);
  } catch {
    return false; // e.g. the change would contradict a dependency
  }
  if (after.some((c) => c.itemId === saved.itemId)) return false;
  for (const c of after) {
    const old = before.find((b) => b.itemId === c.itemId);
    if (!old || c.missedMin > old.missedMin) return false;
  }
  for (const c of clashes(next)) if (!clashesBefore.has(c)) return false;
  return true;
}

/** Options for the earliest fixed item that will be missed. Null when nothing is at risk. */
export function findRescue(event: RunEvent): Rescue | null {
  const conflicts = currentConflicts(event);
  if (conflicts.length === 0) return null;
  const conflict = [...conflicts].sort((a, b) => a.fixedStart.localeCompare(b.fixedStart))[0];
  const fixed = event.items.find((i) => i.id === conflict.itemId)!;
  const cause = event.items.find((i) => i.id === conflict.causeItemId)!;
  const tz = event.timezone;
  const at = (ms: number) => formatClock(ms, tz);
  const saves = `${fixed.title} starts on time at ${at(startOf(fixed))}.`;
  const hi = (i: EventItem) => ((i.ownerName ?? '').trim() ? `Hi ${i.ownerName.trim()}, ` : '');
  const rooms = [...new Map(event.items.filter((i) => room(i.location)).map((i) => [room(i.location), i.location.trim()])).values()];
  const found: RescueOption[] = [];

  const moveRoom = (item: EventItem, weight: number) => {
    for (const to of rooms) {
      if (room(to) === room(item.location)) continue;
      found.push({
        id: `move-room:${item.id}:${room(to)}`,
        kind: 'move-room',
        itemId: item.id,
        title: `Move ${item.title} to ${to}`,
        effect: saves,
        cost: `People have to change rooms. ${to} is free from ${at(startOf(item))} to ${at(endOf(item))}.`,
        disruption: weight,
        ownerName: item.ownerName,
        message: `${hi(item)}${item.title} is moving to ${to}. The time stays ${at(startOf(item))}–${at(endOf(item))}.`,
        patch: { location: to },
      });
    }
  };

  if (cause.status === 'upcoming' && !cause.fixedStart) {
    moveRoom(cause, 15);

    const cut = conflict.missedMin;
    const left = cause.durationMin - cut;
    if (left >= Math.max(SHORTEST_CUT_MIN, cause.durationMin / 2)) {
      found.push({
        id: `trim:${cause.id}:${left}`,
        kind: 'trim',
        itemId: cause.id,
        title: `Cut ${cause.title} to ${left} min`,
        effect: saves,
        cost: `${cause.title} loses ${cut} min${left < cause.minDurationMin ? `, going under its ${cause.minDurationMin} min minimum` : ''}.`,
        disruption: cut * 2,
        ownerName: cause.ownerName,
        message: `${hi(cause)}we need ${cause.title} to finish by ${at(startOf(cause) + left * MIN)}. That gives you ${left} min in place of ${cause.durationMin}.`,
        patch: { durationMin: left, minDurationMin: Math.min(cause.minDurationMin, left) },
      });
    }

    const later = endOf(fixed);
    const wait = Math.round((later - startOf(cause)) / MIN);
    const iso = new Date(later).toISOString();
    found.push({
      id: `hold:${cause.id}`,
      kind: 'hold',
      itemId: cause.id,
      title: `Run ${cause.title} after ${fixed.title}`,
      effect: saves,
      cost: `${cause.title} starts ${wait} min later, at ${at(later)}.`,
      disruption: wait,
      ownerName: cause.ownerName,
      message: `${hi(cause)}${cause.title} will now run after ${fixed.title}, at ${at(later)}–${at(later + cause.durationMin * MIN)}.`,
      // The running order changes, so this becomes the item's plan (as when you edit it).
      patch: { plannedStart: iso, originalStart: iso },
    });
  }
  moveRoom(fixed, 20);

  const before = clashes(event);
  const options = found
    .filter((o) => works(event, o, conflict, conflicts, before))
    .sort((a, b) => a.disruption - b.disruption || a.id.localeCompare(b.id));
  // One room move per item is enough: other rooms would be the same idea again.
  const seen = new Set<string>();
  const distinct = options.filter((o) => {
    const key = `${o.kind}:${o.itemId}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
  return { conflict, options: distinct.slice(0, MAX_OPTIONS) };
}
