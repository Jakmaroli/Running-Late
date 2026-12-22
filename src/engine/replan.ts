// Pure replanning engine. No Forge imports, no I/O, no clock reads:
// the same input always gives the same output, so it is safe to run
// in the browser for a preview and again on the backend before saving.

import {
  Absorption,
  Conflict,
  EventItem,
  ItemChange,
  NotifyPerson,
  ReplanError,
  ReplanResult,
  RunEvent,
  ScheduledTime,
} from './types';

const MS_PER_MIN = 60_000;
const OFFSET_RE = /([zZ]|[+-]\d{2}:\d{2})$/;

type EdgeKind = 'dependency' | 'location';

interface Edge {
  from: string;
  to: string;
  kind: EdgeKind;
}

interface Times {
  start: number;
  end: number;
  dur: number;
}

/** Parse an ISO instant. An explicit offset is required so times never depend on the server's zone. */
export function parseInstant(value: string, context: string): number {
  if (typeof value !== 'string' || !OFFSET_RE.test(value.trim())) {
    throw new ReplanError(
      'INVALID_TIME',
      `${context}: "${value}" must be an ISO time with an offset, e.g. 2026-12-22T09:00:00+05:30`,
    );
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new ReplanError('INVALID_TIME', `${context}: "${value}" is not a valid time`);
  }
  return ms;
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Format an instant as HH:mm in the event's timezone, for human-readable reasons. */
export function formatClock(ms: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms));
}

function assertTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone });
  } catch {
    throw new ReplanError('INVALID_TIMEZONE', `Unknown timezone "${timezone}"`);
  }
}

function validate(event: RunEvent): Map<string, EventItem> {
  if (!event || !Array.isArray(event.items)) {
    throw new ReplanError('INVALID_INPUT', 'Event must have an items array');
  }
  assertTimezone(event.timezone);
  const byId = new Map<string, EventItem>();
  for (const item of event.items) {
    if (!item || typeof item.id !== 'string' || item.id === '') {
      throw new ReplanError('INVALID_INPUT', 'Every item needs a non-empty id');
    }
    if (byId.has(item.id)) {
      throw new ReplanError('DUPLICATE_ID', `Item id "${item.id}" is used more than once`);
    }
    if (!Number.isFinite(item.durationMin) || item.durationMin <= 0) {
      throw new ReplanError('INVALID_INPUT', `"${item.title}": durationMin must be greater than 0`);
    }
    if (
      !Number.isFinite(item.minDurationMin) ||
      item.minDurationMin <= 0 ||
      item.minDurationMin > item.durationMin
    ) {
      throw new ReplanError(
        'INVALID_INPUT',
        `"${item.title}": minDurationMin must be between 1 and durationMin`,
      );
    }
    parseInstant(item.plannedStart, `"${item.title}" plannedStart`);
    if (item.originalStart !== undefined) {
      parseInstant(item.originalStart, `"${item.title}" originalStart`);
    }
    if (
      item.originalDurationMin !== undefined &&
      (!Number.isFinite(item.originalDurationMin) || item.originalDurationMin <= 0)
    ) {
      throw new ReplanError('INVALID_INPUT', `"${item.title}": originalDurationMin must be greater than 0`);
    }
    byId.set(item.id, item);
  }
  for (const item of event.items) {
    for (const dep of item.dependsOn ?? []) {
      if (!byId.has(dep)) {
        throw new ReplanError(
          'UNKNOWN_DEPENDENCY',
          `"${item.title}" depends on "${dep}", which is not in this event`,
        );
      }
    }
  }
  return byId;
}

/** Start/end of the original plan, falling back to the current times. */
function planTimes(it: EventItem): Times {
  const startStr = it.originalStart ?? it.plannedStart;
  const durMin = it.originalDurationMin ?? it.durationMin;
  const start = parseInstant(startStr, `"${it.title}" originalStart`);
  const dur = durMin * MS_PER_MIN;
  return { start, end: start + dur, dur };
}

/**
 * Edges along which delay can travel:
 *  - dependency: A -> B when B.dependsOn includes A
 *  - location:   A -> B when both share a location and, in the ORIGINAL plan,
 *                A ended at or before B started.
 * Using the original plan keeps the room order stable after earlier delays
 * have made items overlap (e.g. a talk now running into a fixed item).
 * Items that overlapped in the original plan are deliberately concurrent and
 * do not push each other.
 */
function buildEdges(items: EventItem[], orig: Map<string, Times>): Edge[] {
  const edges: Edge[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string, kind: EdgeKind) => {
    const key = `${from}>${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, kind });
  };
  for (const item of items) {
    for (const dep of item.dependsOn ?? []) add(dep, item.id, 'dependency');
  }
  for (const a of items) {
    const locA = (a.location ?? '').trim().toLowerCase();
    if (!locA) continue;
    for (const b of items) {
      if (a === b) continue;
      if ((b.location ?? '').trim().toLowerCase() !== locA) continue;
      const ta = orig.get(a.id)!;
      const tb = orig.get(b.id)!;
      if (ta.end <= tb.start && ta.start < tb.start) add(a.id, b.id, 'location');
    }
  }
  return edges;
}

/** Depth-first topological sort. Throws a readable CYCLE error naming the loop. */
function topoSort(items: EventItem[], edges: Edge[], byId: Map<string, EventItem>): string[] {
  const out = new Map<string, Edge[]>();
  for (const item of items) out.set(item.id, []);
  for (const e of edges) out.get(e.from)!.push(e);

  const state = new Map<string, 0 | 1 | 2>(); // 0 new, 1 on stack, 2 finished
  const stack: Edge[] = [];
  const order: string[] = [];

  const visit = (id: string): void => {
    state.set(id, 1);
    for (const e of out.get(id)!) {
      const s = state.get(e.to) ?? 0;
      if (s === 1) {
        const startIdx = stack.findIndex((x) => x.from === e.to);
        const loop = [...(startIdx >= 0 ? stack.slice(startIdx) : []), e];
        const names = [loop[0].from, ...loop.map((x) => x.to)].map((x) => `"${byId.get(x)!.title}"`);
        const viaLocation = loop.some((x) => x.kind === 'location');
        throw new ReplanError(
          'CYCLE',
          viaLocation
            ? `Dependencies contradict the room order: ${names.join(' → ')}. Fix dependsOn or the start times.`
            : `Dependency cycle: ${names.join(' → ')}. Remove one of these dependencies.`,
        );
      }
      if (s === 0) {
        stack.push(e);
        visit(e.to);
        stack.pop();
      }
    }
    state.set(id, 2);
    order.push(id);
  };

  for (const item of items) if ((state.get(item.id) ?? 0) === 0) visit(item.id);
  return order.reverse();
}

/**
 * Replan the rest of the day after `itemId` runs `delayMin` minutes late.
 *
 * Rules:
 *  1. Delay travels only through dependencies and shared locations.
 *  2. Idle gaps absorb delay first; then flexible items shrink toward minDurationMin.
 *  3. Fixed items never move. If one cannot be reached in time it is reported as a conflict.
 *  4. Done items never change.
 *  5. Dependency cycles are rejected.
 *
 * The late item itself: if it is live or fixed, it overruns (its end moves);
 * if it is upcoming and flexible, it starts late (start and end move).
 */
export function replan(event: RunEvent, itemId: string, delayMin: number): ReplanResult {
  const byId = validate(event);
  const target = byId.get(itemId);
  if (!target) throw new ReplanError('UNKNOWN_ITEM', `No item with id "${itemId}"`);
  if (target.status === 'done') {
    throw new ReplanError('ITEM_DONE', `"${target.title}" is already done and cannot run late`);
  }
  if (!Number.isFinite(delayMin) || delayMin < 0) {
    throw new ReplanError('INVALID_INPUT', 'Delay must be zero or more minutes');
  }

  const items = event.items;
  const orig = new Map<string, Times>();
  for (const it of items) {
    const start = parseInstant(it.plannedStart, it.title);
    const dur = it.durationMin * MS_PER_MIN;
    orig.set(it.id, { start, end: start + dur, dur });
  }

  const { order, preds, succs } = graphOf(event, byId);

  const next = new Map<string, Times>();
  const conflicts: Conflict[] = [];
  const absorbed: Absorption[] = [];
  const delayMs = delayMin * MS_PER_MIN;

  for (const id of order) {
    const it = byId.get(id)!;
    const o = orig.get(id)!;

    if (id === itemId) {
      if (it.status === 'live' || it.fixedStart) {
        next.set(id, { start: o.start, end: o.end + delayMs, dur: o.dur + delayMs });
      } else {
        next.set(id, { start: o.start + delayMs, end: o.end + delayMs, dur: o.dur });
      }
      continue;
    }

    // Done items, and items already running, are anchored where they are.
    if (it.status === 'done' || it.status === 'live') {
      next.set(id, { ...o });
      continue;
    }

    // How far each predecessor pushes this item: its overrun minus the idle gap between them.
    let push = 0;
    for (const e of preds.get(id)!) {
      const po = orig.get(e.from)!;
      const pn = next.get(e.from)!;
      const gap = Math.max(0, o.start - po.end);
      push = Math.max(push, pn.end - po.end - gap);
    }

    if (it.fixedStart) {
      next.set(id, { ...o });
      // Only report fixed items this delay made worse; the miss is the TOTAL
      // minutes between the fixed start and the latest predecessor end.
      if (push > 0) {
        const miss = worstPredecessor(id, preds, next, o.start);
        if (miss) conflicts.push(describeConflict(event, byId, it, o.start, miss, next));
      }
      continue;
    }

    // Flexible item: shift by the push, then shrink only as much as the
    // gap to its next item cannot cover (gaps absorb first).
    let dur = o.dur;
    if (push > 0) {
      const downstream = succs.get(id)!.filter((e) => byId.get(e.to)!.status !== 'done');
      if (downstream.length > 0) {
        const minGap = Math.min(
          ...downstream.map((e) => Math.max(0, orig.get(e.to)!.start - o.end)),
        );
        const overflow = push - minGap;
        const room = o.dur - it.minDurationMin * MS_PER_MIN;
        const shrink = Math.max(0, Math.min(overflow, room));
        if (shrink > 0) {
          dur = o.dur - shrink;
          absorbed.push({ itemId: id, minutes: Math.round(shrink / MS_PER_MIN) });
        }
      }
    }
    const start = o.start + push;
    next.set(id, { start, end: start + dur, dur });
  }

  const schedule: ScheduledTime[] = [];
  const changes: ItemChange[] = [];
  for (const it of items) {
    const o = orig.get(it.id)!;
    const n = next.get(it.id)!;
    schedule.push({
      itemId: it.id,
      start: toIso(n.start),
      end: toIso(n.end),
      durationMin: Math.round(n.dur / MS_PER_MIN),
    });
    if (n.start !== o.start || n.end !== o.end) {
      changes.push({
        itemId: it.id,
        title: it.title,
        ownerName: it.ownerName,
        oldStart: toIso(o.start),
        newStart: toIso(n.start),
        oldEnd: toIso(o.end),
        newEnd: toIso(n.end),
        oldDurationMin: it.durationMin,
        newDurationMin: Math.round(n.dur / MS_PER_MIN),
        shiftMin: Math.round((n.start - o.start) / MS_PER_MIN),
        absorbedMin: absorbed.find((a) => a.itemId === it.id)?.minutes ?? 0,
      });
    }
  }

  // People to tell: owners of items that moved, shrank or now conflict.
  // The late item's owner is left out: they are the one reporting it.
  const affected: string[] = [];
  for (const c of changes) if (c.itemId !== itemId) affected.push(c.itemId);
  for (const c of conflicts) if (!affected.includes(c.itemId)) affected.push(c.itemId);

  const people = new Map<string, NotifyPerson>();
  const unassignedItemIds: string[] = [];
  for (const id of affected) {
    const owner = (byId.get(id)!.ownerName ?? '').trim();
    if (!owner) {
      unassignedItemIds.push(id);
      continue;
    }
    const key = owner.toLowerCase();
    if (!people.has(key)) people.set(key, { ownerName: owner, itemIds: [] });
    people.get(key)!.itemIds.push(id);
  }

  return {
    targetItemId: itemId,
    delayMin,
    schedule,
    changes,
    absorbed,
    conflicts,
    notify: [...people.values()],
    unassignedItemIds,
  };
}

interface Graph {
  edges: Edge[];
  order: string[];
  preds: Map<string, Edge[]>;
  succs: Map<string, Edge[]>;
}

function graphOf(event: RunEvent, byId: Map<string, EventItem>): Graph {
  const plan = new Map<string, Times>();
  for (const it of event.items) plan.set(it.id, planTimes(it));
  const edges = buildEdges(event.items, plan);
  const order = topoSort(event.items, edges, byId);
  const preds = new Map<string, Edge[]>();
  const succs = new Map<string, Edge[]>();
  for (const it of event.items) {
    preds.set(it.id, []);
    succs.set(it.id, []);
  }
  for (const e of edges) {
    preds.get(e.to)!.push(e);
    succs.get(e.from)!.push(e);
  }
  return { edges, order, preds, succs };
}

interface Miss {
  edge: Edge;
  missedMs: number;
}

function worstPredecessor(
  id: string,
  preds: Map<string, Edge[]>,
  times: Map<string, Times>,
  fixedStart: number,
): Miss | undefined {
  let worst: Miss | undefined;
  for (const e of preds.get(id)!) {
    const late = times.get(e.from)!.end - fixedStart;
    if (late > 0 && (!worst || late > worst.missedMs)) worst = { edge: e, missedMs: late };
  }
  return worst;
}

function describeConflict(
  event: RunEvent,
  byId: Map<string, EventItem>,
  it: EventItem,
  fixedStart: number,
  miss: Miss,
  times: Map<string, Times>,
): Conflict {
  const c = byId.get(miss.edge.from)!;
  const causeEnd = formatClock(times.get(c.id)!.end, event.timezone);
  return {
    itemId: it.id,
    title: it.title,
    ownerName: it.ownerName,
    fixedStart: toIso(fixedStart),
    missedMin: Math.round(miss.missedMs / MS_PER_MIN),
    causeItemId: c.id,
    reason:
      miss.edge.kind === 'dependency'
        ? `"${it.title}" needs "${c.title}" first, which now ends at ${causeEnd}`
        : `"${c.title}" now holds ${it.location} until ${causeEnd}`,
  };
}

/**
 * Fixed items that, in the CURRENT schedule, cannot start on time because a
 * dependency or the previous item in their room ends after their fixed start.
 * Used by the timeline to warn that later times assume the fixed item starts on time.
 */
export function currentConflicts(event: RunEvent): Conflict[] {
  const byId = validate(event);
  const { preds } = graphOf(event, byId);
  const times = new Map<string, Times>();
  for (const it of event.items) {
    const start = parseInstant(it.plannedStart, it.title);
    times.set(it.id, { start, end: start + it.durationMin * MS_PER_MIN, dur: it.durationMin * MS_PER_MIN });
  }
  const out: Conflict[] = [];
  for (const it of event.items) {
    if (!it.fixedStart || it.status === 'done') continue;
    const start = times.get(it.id)!.start;
    const miss = worstPredecessor(it.id, preds, times, start);
    if (miss) out.push(describeConflict(event, byId, it, start, miss, times));
  }
  return out;
}

/**
 * Minutes behind the original plan: the largest amount any item now ends
 * later than it was first planned to. 0 when on (or ahead of) plan.
 */
export function minutesBehindPlan(event: RunEvent): number {
  let worst = 0;
  for (const it of event.items) {
    if (it.originalStart === undefined || it.originalDurationMin === undefined) continue;
    const origEnd = Date.parse(it.originalStart) + it.originalDurationMin * MS_PER_MIN;
    const curEnd = Date.parse(it.plannedStart) + it.durationMin * MS_PER_MIN;
    worst = Math.max(worst, Math.round((curEnd - origEnd) / MS_PER_MIN));
  }
  return worst;
}

/** Return a copy of the event with the replanned times written into its items. */
export function applyReplan(event: RunEvent, result: ReplanResult): RunEvent {
  const changed = new Map(result.changes.map((c) => [c.itemId, c]));
  return {
    ...event,
    items: event.items.map((it) => {
      const c = changed.get(it.id);
      if (!c) return it;
      return { ...it, plannedStart: c.newStart, durationMin: c.newDurationMin };
    }),
  };
}
