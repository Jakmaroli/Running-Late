import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: {}, ForgeKvsAPIError: class {} }));

import { instantToZoned, replan, zonedToInstant } from '../src/engine';
import { AppError } from '../src/backend/errors';
import type { Kv } from '../src/backend/kv';
import * as store from '../src/backend/store';
import * as v from '../src/backend/validate';
import {
  eventToInput,
  validateEventInput,
  type EventInput,
  type FieldError,
  type ItemInput,
} from '../src/shared/eventInput';

function memoryKv() {
  const data = new Map<string, unknown>();
  const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
  const kv: Kv & { data: Map<string, unknown> } = {
    data,
    async get<T>(key: string) {
      return clone(data.get(key)) as T | undefined;
    },
    async tryLock(key) {
      if (data.has(key)) return false;
      data.set(key, 1);
      return true;
    },
    async unlock(key) {
      data.delete(key);
    },
    async write(sets, deletes = []) {
      for (const [k, val] of sets) data.set(k, clone(val));
      for (const k of deletes) data.delete(k);
    },
  };
  return kv;
}

const NOW = new Date('2026-12-22T10:03:00Z');
const TZ = 'Asia/Kolkata';

function row(p: Partial<ItemInput> & { id: string; title: string; start: string }): ItemInput {
  return {
    durationMin: 60,
    minDurationMin: 60,
    location: 'Hall',
    ownerName: 'Asha',
    fixedStart: false,
    dependsOn: [],
    jiraIssueKey: '',
    ...p,
  };
}

function input(items?: ItemInput[], over: Partial<EventInput> = {}): EventInput {
  return {
    name: 'Tech Fest',
    date: '2026-12-22',
    timezone: TZ,
    items: items ?? [
      row({ id: 'a', title: 'Opening', start: '2026-12-22T09:00' }),
      row({ id: 'b', title: 'Lunch', start: '2026-12-22T10:00', durationMin: 45, minDurationMin: 30, ownerName: 'Ravi' }),
    ],
    ...over,
  };
}

const errorsFor = (inp: EventInput): FieldError[] => validateEventInput(inp);
const has = (errs: FieldError[], row: number | null, field: string) =>
  errs.some((e) => e.row === row && e.field === field);

async function appError(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error('expected rejection');
}

describe('time zone conversion', () => {
  it('converts wall-clock times in a fixed-offset zone', () => {
    expect(new Date(zonedToInstant('2026-12-22T09:00', 'Asia/Kolkata')!).toISOString()).toBe('2026-12-22T03:30:00.000Z');
    expect(new Date(zonedToInstant('2026-12-22T00:00', 'UTC')!).toISOString()).toBe('2026-12-22T00:00:00.000Z');
  });

  it('respects daylight saving on either side of the change', () => {
    // New York: UTC-5 in winter, UTC-4 after 8 Mar 2026 (clocks go forward at 02:00).
    expect(new Date(zonedToInstant('2026-03-08T01:30', 'America/New_York')!).toISOString()).toBe('2026-03-08T06:30:00.000Z');
    expect(new Date(zonedToInstant('2026-03-08T03:30', 'America/New_York')!).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(new Date(zonedToInstant('2026-07-01T09:00', 'America/New_York')!).toISOString()).toBe('2026-07-01T13:00:00.000Z');
  });

  it('round-trips and rejects impossible dates', () => {
    for (const tz of ['Asia/Kolkata', 'America/New_York', 'Australia/Lord_Howe', 'UTC']) {
      const local = '2026-10-04T12:15';
      expect(instantToZoned(zonedToInstant(local, tz)!, tz)).toBe(local);
    }
    expect(zonedToInstant('2026-02-30T10:00', TZ)).toBeUndefined();
    expect(zonedToInstant('2026-12-22T24:00', TZ)).toBeUndefined();
    expect(zonedToInstant('2026-12-22 09:00', TZ)).toBeUndefined();
    expect(zonedToInstant('', TZ)).toBeUndefined();
  });
});

describe('event form validation', () => {
  it('accepts a good event', () => {
    expect(errorsFor(input())).toEqual([]);
  });

  it('checks the event details', () => {
    expect(has(errorsFor(input(undefined, { name: '  ' })), null, 'name')).toBe(true);
    expect(has(errorsFor(input(undefined, { name: 'x'.repeat(81) })), null, 'name')).toBe(true);
    expect(has(errorsFor(input(undefined, { date: '2026-13-01' })), null, 'date')).toBe(true);
    expect(has(errorsFor(input(undefined, { timezone: 'Mars/Base' })), null, 'timezone')).toBe(true);
    expect(has(errorsFor(input([])), null, 'items')).toBe(true);
    const many = Array.from({ length: 61 }, (_, i) => row({ id: `r${i}`, title: `T${i}`, start: '2026-12-22T09:00', location: `L${i}` }));
    expect(has(errorsFor(input(many)), null, 'items')).toBe(true);
  });

  it('puts each row problem on that row', () => {
    const errs = errorsFor(
      input([
        row({ id: 'a', title: 'Fine', start: '2026-12-22T09:00' }),
        row({ id: 'b', title: ' ', start: 'tomorrow', durationMin: NaN, minDurationMin: 0 }),
        row({ id: 'c', title: 'Long', start: '2026-12-22T11:00', durationMin: 30, minDurationMin: 45, jiraIssueKey: 'ops-1' }),
        row({ id: 'd', title: 'Big', start: '2026-12-22T12:00', durationMin: 1441, location: 'x'.repeat(41) }),
      ]),
    );
    expect(errs.filter((e) => e.row === 0)).toEqual([]);
    for (const f of ['title', 'start', 'durationMin', 'minDurationMin']) expect(has(errs, 1, f)).toBe(true);
    expect(has(errs, 2, 'minDurationMin')).toBe(true);
    expect(has(errs, 2, 'jiraIssueKey')).toBe(true);
    expect(has(errs, 3, 'durationMin')).toBe(true);
    expect(has(errs, 3, 'location')).toBe(true);
  });

  it('rejects fractional minutes and duplicate or invalid row ids', () => {
    const errs = errorsFor(
      input([
        row({ id: 'a', title: 'A', start: '2026-12-22T09:00', durationMin: 10.5 }),
        row({ id: 'a', title: 'B', start: '2026-12-22T10:00', location: 'Other' }),
        row({ id: 'bad id!', title: 'C', start: '2026-12-22T11:00', location: 'Third' }),
      ]),
    );
    expect(has(errs, 0, 'durationMin')).toBe(true);
    expect(has(errs, 1, 'id')).toBe(true);
    expect(has(errs, 2, 'id')).toBe(true);
  });

  it('checks dependencies: missing, self, duplicate', () => {
    const errs = errorsFor(
      input([
        row({ id: 'a', title: 'A', start: '2026-12-22T09:00', dependsOn: ['a', 'ghost', 'b', 'b'] }),
        row({ id: 'b', title: 'B', start: '2026-12-22T10:00', location: 'Other' }),
      ]),
    );
    const messages = errs.filter((e) => e.row === 0 && e.field === 'dependsOn').map((e) => e.message);
    expect(messages.join(' ')).toMatch(/itself/);
    expect(messages.join(' ')).toMatch(/no longer exists/);
    expect(messages.join(' ')).toMatch(/twice/);
  });

  it('rejects a dependency loop and tells every row in it', () => {
    const errs = errorsFor(
      input([
        row({ id: 'a', title: 'A', start: '2026-12-22T09:00', location: 'L1', dependsOn: ['c'] }),
        row({ id: 'b', title: 'B', start: '2026-12-22T10:00', location: 'L2', dependsOn: ['a'] }),
        row({ id: 'c', title: 'C', start: '2026-12-22T11:00', location: 'L3', dependsOn: ['b'] }),
        row({ id: 'd', title: 'D', start: '2026-12-22T12:00', location: 'L4' }),
      ]),
    );
    for (const r of [0, 1, 2]) expect(errs.some((e) => e.row === r && e.message.includes('dependency loop'))).toBe(true);
    expect(errs.some((e) => e.row === 3)).toBe(false);
  });

  it('rejects a dependency that contradicts the order of items in one room', () => {
    const errs = errorsFor(
      input([
        row({ id: 'a', title: 'Morning', start: '2026-12-22T09:00', dependsOn: ['b'] }),
        row({ id: 'b', title: 'Afternoon', start: '2026-12-22T14:00' }),
      ]),
    );
    expect(errs.some((e) => e.row === null && e.message.includes('room order'))).toBe(true);
  });

  it('accepts items that cross midnight', () => {
    expect(
      errorsFor(
        input([
          row({ id: 'a', title: 'Night', start: '2026-12-22T23:00', durationMin: 120, minDurationMin: 120 }),
          row({ id: 'b', title: 'Late snack', start: '2026-12-23T01:00', durationMin: 30, minDurationMin: 30 }),
        ]),
      ),
    ).toEqual([]);
  });
});

describe('createEvent', () => {
  it('creates an event that works with the engine, with originals equal to the plan', async () => {
    const kv = memoryKv();
    const state = await store.createEvent(kv, input(), null, NOW, 'ev-1');
    const ev = state.event!;
    expect(ev).toMatchObject({ id: 'ev-1', name: 'Tech Fest', timezone: TZ, version: 1 });
    expect(ev.items[0]).toMatchObject({
      plannedStart: '2026-12-22T03:30:00.000Z',
      originalStart: '2026-12-22T03:30:00.000Z',
      originalDurationMin: 60,
      status: 'upcoming',
    });
    expect((await store.getState(kv)).event!.id).toBe('ev-1');
    // It replans like any other event.
    const r = replan(ev, 'a', 20);
    expect(r.changes.map((c) => c.itemId)).toEqual(['a', 'b']);
    expect(r.absorbed).toEqual([]); // 'b' is the last item in its room, so nothing to shrink
  });

  it('returns every row error and saves nothing when the input is invalid', async () => {
    const kv = memoryKv();
    const bad = input([row({ id: 'a', title: '', start: 'x' }), row({ id: 'b', title: 'B', start: '2026-12-22T10:00', durationMin: 0 })]);
    const err = await appError(store.createEvent(kv, bad, null, NOW, 'ev-1'));
    expect(err.code).toBe('INVALID_INPUT');
    expect(err.details!.some((d) => d.row === 0 && d.field === 'title')).toBe(true);
    expect(err.details!.some((d) => d.row === 0 && d.field === 'start')).toBe(true);
    expect(err.details!.some((d) => d.row === 1 && d.field === 'durationMin')).toBe(true);
    expect((await store.getState(kv)).event).toBeNull();
  });

  it('replaces the current event only when told which version it is replacing', async () => {
    const kv = memoryKv();
    const first = (await store.createEvent(kv, input(), null, NOW, 'ev-1')).event!;
    expect((await appError(store.createEvent(kv, input(), null, NOW, 'ev-2'))).code).toBe('VERSION_CONFLICT');
    expect((await appError(store.createEvent(kv, input(), { eventId: first.id, version: 99 }, NOW, 'ev-2'))).code).toBe('VERSION_CONFLICT');
    expect((await store.getState(kv)).event!.id).toBe('ev-1');

    const second = await store.createEvent(kv, input(undefined, { name: 'Second' }), { eventId: 'ev-1', version: 1 }, NOW, 'ev-2');
    expect(second.event!.name).toBe('Second');
    expect(kv.data.has(store.eventKey('ev-1'))).toBe(false); // the old event is removed
    expect(kv.data.get(store.ACTIVE_KEY)).toBe('ev-2');
  });

  it('replaces the sample event, and the sample replaces a custom event', async () => {
    const kv = memoryKv();
    const sample = (await store.loadSample(kv, TZ, NOW)).event!;
    await store.createEvent(kv, input(), { eventId: sample.id, version: sample.version }, NOW, 'ev-1');
    expect(kv.data.has(store.eventKey(sample.id))).toBe(false);
    await store.loadSample(kv, TZ, NOW);
    expect(kv.data.has(store.eventKey('ev-1'))).toBe(false);
    expect((await store.getState(kv)).event!.id).toBe(sample.id);
  });
});

describe('updateEvent', () => {
  it('keeps statuses and the original plan for rows left alone, and rebases rows that were edited', async () => {
    const kv = memoryKv();
    await store.createEvent(kv, input(), null, NOW, 'ev-1');
    await store.setStatus(kv, { eventId: 'ev-1', itemId: 'a', status: 'live', expectedVersion: 1 }, NOW);
    await store.applyDelay(kv, { eventId: 'ev-1', itemId: 'a', delayMin: 20, expectedVersion: 2 }, NOW);
    const delayed = (await store.getState(kv)).event!;
    expect(delayed.items[1].plannedStart).not.toBe(delayed.items[1].originalStart);

    // Rename the event and change only item "a"'s owner, plus rename "b"; leave times alone.
    const form = eventToInput(delayed);
    form.name = 'Tech Fest 2';
    form.items[0].ownerName = 'Meera';
    form.items[1].title = 'Lunch break';
    const state = await store.updateEvent(kv, { eventId: 'ev-1', expectedVersion: 3, event: form }, NOW);
    const ev = state.event!;
    expect(ev.name).toBe('Tech Fest 2');
    expect(ev.version).toBe(4);
    expect(ev.items[0]).toMatchObject({ ownerName: 'Meera', status: 'live', originalStart: delayed.items[0].originalStart });
    expect(ev.items[1]).toMatchObject({ title: 'Lunch break', originalStart: delayed.items[1].originalStart });
    expect(state.behindPlanMin).toBe(20); // still behind plan: the history was kept
    expect(state.undo).toBeNull(); // editing the plan clears Undo

    // Now change the start of "b": that item's plan is rebased.
    const form2 = eventToInput(ev);
    form2.items[1].start = '2026-12-22T11:00';
    const ev2 = (await store.updateEvent(kv, { eventId: 'ev-1', expectedVersion: 4, event: form2 }, NOW)).event!;
    expect(ev2.items[1].originalStart).toBe(ev2.items[1].plannedStart);
    expect(ev2.items[1].originalDurationMin).toBe(ev2.items[1].durationMin);
  });

  it('does not allow the timezone to change', async () => {
    const kv = memoryKv();
    await store.createEvent(kv, input(), null, NOW, 'ev-1');
    const form = eventToInput((await store.getState(kv)).event!);
    form.timezone = 'America/New_York';
    const err = await appError(store.updateEvent(kv, { eventId: 'ev-1', expectedVersion: 1, event: form }, NOW));
    expect(err.details).toEqual([{ row: null, field: 'timezone', message: 'The timezone can’t be changed after the event is created.' }]);
  });

  it('adds new rows as upcoming and drops deleted rows', async () => {
    const kv = memoryKv();
    await store.createEvent(kv, input(), null, NOW, 'ev-1');
    const form = eventToInput((await store.getState(kv)).event!);
    form.items.pop();
    form.items.push(row({ id: 'n1', title: 'Photo', start: '2026-12-22T12:00' }));
    const ev = (await store.updateEvent(kv, { eventId: 'ev-1', expectedVersion: 1, event: form }, NOW)).event!;
    expect(ev.items.map((i) => i.id)).toEqual(['a', 'n1']);
    expect(ev.items[1]).toMatchObject({ status: 'upcoming', originalDurationMin: 60 });
  });

  it('rejects a stale version and invalid rows, leaving the event untouched', async () => {
    const kv = memoryKv();
    await store.createEvent(kv, input(), null, NOW, 'ev-1');
    await store.setStatus(kv, { eventId: 'ev-1', itemId: 'a', status: 'live', expectedVersion: 1 }, NOW);
    const form = eventToInput((await store.getState(kv)).event!);
    expect((await appError(store.updateEvent(kv, { eventId: 'ev-1', expectedVersion: 1, event: form }, NOW))).code).toBe('VERSION_CONFLICT');

    form.items[0].title = '';
    const err = await appError(store.updateEvent(kv, { eventId: 'ev-1', expectedVersion: 2, event: form }, NOW));
    expect(err.code).toBe('INVALID_INPUT');
    expect(err.details).toEqual([{ row: 0, field: 'title', message: 'Enter a title.' }]);
    expect((await store.getState(kv)).event!.version).toBe(2);
    form.items[0].title = 'Opening';
    expect((await appError(store.updateEvent(kv, { eventId: 'nope', expectedVersion: 1, event: form }, NOW))).code).toBe('NOT_FOUND');
  });

  it('keeps Jira issue keys, trimmed', async () => {
    const kv = memoryKv();
    const inp = input([row({ id: 'a', title: 'A', start: '2026-12-22T09:00', jiraIssueKey: ' OPS-12 ' })]);
    const ev = (await store.createEvent(kv, inp, null, NOW, 'ev-1')).event!;
    expect(ev.items[0].jiraIssueKey).toBe('OPS-12');
  });
});

describe('event payload parsing', () => {
  const payload = (over: Record<string, unknown> = {}) => ({
    event: {
      name: 'N',
      date: '2026-12-22',
      timezone: TZ,
      items: [{ id: 'a', title: 'A', start: '2026-12-22T09:00', durationMin: 60, minDurationMin: 30, location: 'H', ownerName: 'O', fixedStart: true, dependsOn: [], jiraIssueKey: 'OPS-1' }],
    },
    replacing: null,
    ...over,
  });
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as AppError).code;
    }
    return 'accepted';
  };

  it('accepts a well-formed payload and turns blank numbers into NaN for field validation', () => {
    expect(code(() => v.parseCreateEvent(payload()))).toBe('accepted');
    const p = payload();
    (p.event.items[0] as Record<string, unknown>).durationMin = null;
    expect(Number.isNaN(v.parseCreateEvent(p).input.items[0].durationMin)).toBe(true);
  });

  it('rejects malformed payloads', () => {
    expect(code(() => v.parseCreateEvent(null))).toBe('INVALID_INPUT');
    expect(code(() => v.parseCreateEvent({ event: { name: 5, items: [] } }))).toBe('INVALID_INPUT');
    expect(code(() => v.parseCreateEvent({ event: { name: 'x', date: '', timezone: '', items: 'no' } }))).toBe('INVALID_INPUT');
    expect(code(() => v.parseCreateEvent(payload({ replacing: { eventId: '../x', version: 1 } })))).toBe('INVALID_INPUT');
    expect(code(() => v.parseCreateEvent(payload({ replacing: { eventId: 'e', version: 0 } })))).toBe('INVALID_INPUT');
    const bad = payload();
    (bad.event.items[0] as Record<string, unknown>).dependsOn = 'a';
    expect(code(() => v.parseCreateEvent(bad))).toBe('INVALID_INPUT');
    const bad2 = payload();
    (bad2.event.items[0] as Record<string, unknown>).durationMin = '60';
    expect(code(() => v.parseCreateEvent(bad2))).toBe('INVALID_INPUT');
    expect(code(() => v.parseUpdateEvent({ eventId: 'e', expectedVersion: 1, event: null }))).toBe('INVALID_INPUT');
  });
});
