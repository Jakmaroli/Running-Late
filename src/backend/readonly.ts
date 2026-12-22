// Read-only views of the event for the Rovo agent. These functions are given a store that can only
// `get`: there is no write, lock or delete method to call, so they cannot change the plan.

import {
  applyReplan,
  currentConflicts,
  findRescue,
  formatClock,
  minutesBehindPlan,
  notifyMessages,
  parseInstant,
  replan,
  ReplanError,
  shortenedItems,
} from '../engine';
import type { EventItem, RunEvent } from '../engine';
import type { StoredEvent } from '../shared/api';
import type { Kv } from './kv';
import { ACTIVE_KEY, eventKey } from './store';
import { MAX_DELAY_MIN } from './validate';

export type ReadOnlyKv = Pick<Kv, 'get'>;

export type Answer<T> = ({ ok: true } & T) | { ok: false; error: string };

const MIN = 60_000;

const NO_EVENT = 'No event is loaded in Running Late yet. Open the Running Late page and create or load one.';

export async function readActiveEvent(kv: ReadOnlyKv): Promise<StoredEvent | null> {
  const id = await kv.get<string>(ACTIVE_KEY);
  if (!id) return null;
  return (await kv.get<StoredEvent>(eventKey(id))) ?? null;
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();
/** "Tue 09:00": the weekday keeps overnight events unambiguous. */
function stamp(iso: string, tz: string): string {
  let f = dayFormats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short' });
    dayFormats.set(tz, f);
  }
  const ms = parseInstant(iso, 'time');
  return `${f.format(new Date(ms))} ${formatClock(ms, tz)}`;
}

const endIso = (i: EventItem) => new Date(parseInstant(i.plannedStart, i.title) + i.durationMin * MIN).toISOString();

export interface StatusAnswer {
  event: { name: string; timezone: string };
  asOf: string;
  summary: string;
  minutesBehindPlan: number;
  live: Array<{ title: string; location: string; owner: string; endsAt: string; minutesLeft: number }>;
  next: { title: string; startsAt: string; location: string } | null;
  fixedTimesAtRisk: Array<{ title: string; fixedAt: string; wouldStartMinutesLate: number; reason: string; owner: string }>;
  planChanged: false;
}

/** What is live now, how far behind plan the day is, and which fixed times are at risk. */
export async function eventStatus(kv: ReadOnlyKv, now: Date): Promise<Answer<StatusAnswer>> {
  const event = await readActiveEvent(kv);
  if (!event) return { ok: false, error: NO_EVENT };
  const tz = event.timezone;
  const nowMs = now.getTime();
  let conflicts;
  try {
    conflicts = currentConflicts(event);
  } catch (err) {
    if (err instanceof ReplanError) return { ok: false, error: `The saved plan can't be read: ${err.message}` };
    throw err;
  }
  const behind = minutesBehindPlan(event);
  const byStart = [...event.items].sort((a, b) => Date.parse(a.plannedStart) - Date.parse(b.plannedStart));
  const next = byStart.find((i) => i.status === 'upcoming');
  return {
    ok: true,
    event: { name: event.name, timezone: tz },
    asOf: stamp(now.toISOString(), tz),
    summary: behind > 0 ? `${behind} min behind plan` : 'On plan',
    minutesBehindPlan: behind,
    live: byStart
      .filter((i) => i.status === 'live')
      .map((i) => ({
        title: i.title,
        location: i.location,
        owner: i.ownerName,
        endsAt: stamp(endIso(i), tz),
        // Negative once the item has run past its planned end.
        minutesLeft: Math.ceil((parseInstant(endIso(i), i.title) - nowMs) / MIN),
      })),
    next: next ? { title: next.title, startsAt: stamp(next.plannedStart, tz), location: next.location } : null,
    fixedTimesAtRisk: conflicts.map((c) => ({
      title: c.title,
      fixedAt: stamp(c.fixedStart, tz),
      wouldStartMinutesLate: c.missedMin,
      reason: c.reason,
      owner: c.ownerName,
    })),
    planChanged: false,
  };
}

/** Find an item by id or by (part of) its title. Returns the item, or a reason it could not be chosen. */
export function findItem(event: RunEvent, query: string): { item: EventItem } | { error: string } {
  const q = query.trim().toLowerCase();
  if (!q) return { error: 'Say which item you mean.' };
  const open = event.items;
  const exact = open.filter((i) => i.id.toLowerCase() === q || i.title.trim().toLowerCase() === q);
  const pool = exact.length > 0 ? exact : open.filter((i) => i.title.toLowerCase().includes(q));
  if (pool.length === 1) return { item: pool[0] };
  if (pool.length === 0) {
    const names = open.slice(0, 12).map((i) => i.title).join('; ');
    return { error: `No item matches “${query.trim()}”. Items in this event: ${names}${open.length > 12 ? '; …' : ''}.` };
  }
  return { error: `“${query.trim()}” matches more than one item: ${pool.slice(0, 6).map((i) => i.title).join('; ')}. Say which one.` };
}

export interface WhatIfAnswer {
  scenario: string;
  effect: {
    itemsThatMove: Array<{ title: string; from: string; to: string; shiftMin: number }>;
    shortened: Array<{ title: string; from: string; to: string }>;
    fixedTimesMissed: Array<{ title: string; fixedAt: string; wouldStartMinutesLate: number; reason: string }>;
    peopleToTell: string[];
  };
  rescueOptions: Array<{ title: string; whatItAchieves: string; whatItCosts: string; tell: string; message: string }>;
  planChanged: false;
}

/** The effect of an item running late, worked out on a copy. Nothing is saved. */
export async function whatIfLate(kv: ReadOnlyKv, input: { item: string; minutes: number }): Promise<Answer<WhatIfAnswer>> {
  const event = await readActiveEvent(kv);
  if (!event) return { ok: false, error: NO_EVENT };
  const found = findItem(event, input.item);
  if ('error' in found) return { ok: false, error: found.error };
  const tz = event.timezone;
  let result;
  try {
    result = replan(event, found.item.id, input.minutes);
  } catch (err) {
    if (err instanceof ReplanError) return { ok: false, error: err.message };
    throw err;
  }
  // Rescue options are looked for on a copy of the plan as it would be after the delay.
  const after = applyReplan(event, result);
  let rescue = null;
  try {
    rescue = findRescue(after);
  } catch (err) {
    if (!(err instanceof ReplanError)) throw err;
  }
  return {
    ok: true,
    scenario: `${found.item.title} runs ${input.minutes} min late`,
    effect: {
      itemsThatMove: result.changes.map((c) => ({
        title: c.title,
        from: `${stamp(c.oldStart, tz)}–${formatClock(parseInstant(c.oldEnd, c.title), tz)}`,
        to: `${stamp(c.newStart, tz)}–${formatClock(parseInstant(c.newEnd, c.title), tz)}`,
        shiftMin: c.shiftMin,
      })),
      shortened: shortenedItems(event, result).map((s) => ({
        title: s.title,
        from: `${s.oldDurationMin} min`,
        to: `${s.newDurationMin} min`,
      })),
      fixedTimesMissed: result.conflicts.map((c) => ({
        title: c.title,
        fixedAt: stamp(c.fixedStart, tz),
        wouldStartMinutesLate: c.missedMin,
        reason: c.reason,
      })),
      peopleToTell: notifyMessages(event, result).map((m) => m.ownerName),
    },
    rescueOptions: (rescue?.options ?? []).map((o) => ({
      title: o.title,
      whatItAchieves: o.effect,
      whatItCosts: o.cost,
      tell: o.ownerName || 'the team',
      message: o.message,
    })),
    planChanged: false,
  };
}

/** Inputs from the model are untrusted text: check them before use. */
export function parseWhatIf(payload: unknown): { item: string; minutes: number } | { error: string } {
  const o = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const item = typeof o.item === 'string' ? o.item.trim() : '';
  if (!item) return { error: 'Say which item might run late.' };
  if (item.length > 80) return { error: 'That item name is too long.' };
  const raw = o.minutes;
  const minutes = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,4}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_DELAY_MIN) {
    return { error: `Minutes must be a whole number from 1 to ${MAX_DELAY_MIN}.` };
  }
  return { item, minutes };
}
