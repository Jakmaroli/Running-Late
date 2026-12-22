import { beforeEach, describe, expect, it, vi } from 'vitest';

// store.ts imports kv.ts only for the Kv type, but kv.ts imports @forge/kvs.
// Stub it so tests never touch the real platform.
vi.mock('@forge/kvs', () => ({ kvs: {}, ForgeKvsAPIError: class {} }));

import { AppError } from '../src/backend/errors';
import type { Kv } from '../src/backend/kv';
import * as store from '../src/backend/store';
import * as v from '../src/backend/validate';
import type { StoredEvent } from '../src/shared/api';
import { notifyMessages, replan, shortenedItems } from '../src/engine';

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
const LATER = new Date('2026-12-22T10:10:00Z');
const TZ = 'Asia/Kolkata';

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as AppError).code;
  }
  throw new Error('expected rejection');
}

describe('store', () => {
  let kv: ReturnType<typeof memoryKv>;
  let ev: StoredEvent;

  beforeEach(async () => {
    kv = memoryKv();
    ev = (await store.loadSample(kv, TZ, NOW)).event!;
  });

  it('starts empty, then loads the sample at version 1', async () => {
    const empty = await store.getState(memoryKv());
    expect(empty.event).toBeNull();
    expect(ev.version).toBe(1);
    expect((await store.getState(kv)).event!.items).toHaveLength(ev.items.length);
  });

  it('apply keeps originals, bumps the version and reports minutes behind plan', async () => {
    const { state, result } = await store.applyDelay(
      kv,
      { eventId: ev.id, itemId: 'workshop', delayMin: 20, expectedVersion: 1 },
      LATER,
    );
    expect(result.conflicts.map((c) => c.itemId)).toEqual(['stream']);
    const e = state.event!;
    expect(e.version).toBe(2);
    const tea = e.items.find((i) => i.id === 'tea')!;
    const origTea = ev.items.find((i) => i.id === 'tea')!;
    expect(tea.durationMin).toBe(20);
    expect(tea.originalDurationMin).toBe(30);
    expect(tea.originalStart).toBe(origTea.plannedStart);
    expect(tea.plannedStart).not.toBe(origTea.plannedStart);
    expect(state.behindPlanMin).toBe(20);
    expect(state.conflicts.map((c) => [c.itemId, c.missedMin])).toEqual([['stream', 10]]);
    expect(state.undo).toEqual({ label: '+20 min on "Workshop: pitching your hack"' });
  });

  it('rejects a save based on an old version', async () => {
    await store.setStatus(kv, { eventId: ev.id, itemId: 'tea', status: 'live', expectedVersion: 1 }, LATER);
    expect(await code(store.setStatus(kv, { eventId: ev.id, itemId: 'tea', status: 'done', expectedVersion: 1 }, LATER))).toBe('VERSION_CONFLICT');
    expect(await code(store.applyDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 5, expectedVersion: 1 }, LATER))).toBe('VERSION_CONFLICT');
  });

  it('rejects a save while another save holds the lock', async () => {
    kv.data.set(store.lockKey(ev.id), 1);
    expect(await code(store.setStatus(kv, { eventId: ev.id, itemId: 'tea', status: 'live', expectedVersion: 1 }, LATER))).toBe('BUSY');
  });

  it('releases the lock after a failed save', async () => {
    await code(store.setStatus(kv, { eventId: ev.id, itemId: 'tea', status: 'live', expectedVersion: 9 }, LATER));
    expect(kv.data.has(store.lockKey(ev.id))).toBe(false);
  });

  it('undo restores the exact state before Apply, with a newer version', async () => {
    const before = (await store.getState(kv)).event!;
    await store.applyDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 20, expectedVersion: 1 }, LATER);
    const restored = await store.undo(kv, { eventId: ev.id, expectedVersion: 2 }, LATER);
    expect(restored.event!.items).toEqual(before.items);
    expect(restored.event!.version).toBe(3);
    expect(restored.undo).toBeNull();
    expect(await code(store.undo(kv, { eventId: ev.id, expectedVersion: 3 }, LATER))).toBe('NOTHING_TO_UNDO');
  });

  it('undo only restores the last Apply', async () => {
    await store.applyDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 5, expectedVersion: 1 }, LATER);
    const afterFirst = (await store.getState(kv)).event!;
    await store.applyDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 10, expectedVersion: 2 }, LATER);
    const restored = await store.undo(kv, { eventId: ev.id, expectedVersion: 3 }, LATER);
    expect(restored.event!.items).toEqual(afterFirst.items);
  });

  it('undo is not offered once something else changed after Apply', async () => {
    await store.applyDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 5, expectedVersion: 1 }, LATER);
    const s = await store.setStatus(kv, { eventId: ev.id, itemId: 'workshop', status: 'done', expectedVersion: 2 }, LATER);
    expect(s.undo).toBeNull();
    expect(await code(store.undo(kv, { eventId: ev.id, expectedVersion: 3 }, LATER))).toBe('NOTHING_TO_UNDO');
  });

  it('loading the sample again resets it to a fresh copy and clears undo', async () => {
    await store.applyDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 20, expectedVersion: 1 }, LATER);
    const reset = await store.loadSample(kv, TZ, NOW);
    expect(reset.event!.items).toEqual(ev.items);
    expect(reset.event!.version).toBe(3);
    expect(reset.undo).toBeNull();
    expect(reset.behindPlanMin).toBe(0);
  });

  it('preview does not save anything', async () => {
    const r = await store.previewDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 20 });
    expect(r.changes.length).toBeGreaterThan(0);
    expect((await store.getState(kv)).event!.version).toBe(1);
  });

  it('maps engine errors to readable app errors', async () => {
    expect(await code(store.previewDelay(kv, { eventId: ev.id, itemId: 'checkin', delayMin: 5 }))).toBe('REPLAN_FAILED');
    expect(await code(store.setStatus(kv, { eventId: ev.id, itemId: 'ghost', status: 'live', expectedVersion: 1 }, LATER))).toBe('NOT_FOUND');
    expect(await code(store.previewDelay(kv, { eventId: 'nope', itemId: 'x', delayMin: 5 }))).toBe('NOT_FOUND');
  });
});

describe('resolver input validation', () => {
  const invalid = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as AppError).code;
    }
    return 'accepted';
  };

  it('rejects malformed payloads', () => {
    expect(invalid(() => v.parseLoadSample(null))).toBe('INVALID_INPUT');
    expect(invalid(() => v.parseLoadSample({ timezone: 'Mars/Base' }))).toBe('INVALID_INPUT');
    expect(invalid(() => v.parseSetStatus({ eventId: 'e', itemId: 'i', status: 'late', expectedVersion: 1 }))).toBe('INVALID_INPUT');
    expect(invalid(() => v.parseSetStatus({ eventId: 'e', itemId: '../x', status: 'live', expectedVersion: 1 }))).toBe('INVALID_INPUT');
    expect(invalid(() => v.parseSetStatus({ eventId: 'e', itemId: 'i', status: 'live', expectedVersion: 0 }))).toBe('INVALID_INPUT');
    expect(invalid(() => v.parseApply({ eventId: 'e', itemId: 'i', delayMin: 2.5, expectedVersion: 1 }))).toBe('INVALID_INPUT');
    expect(invalid(() => v.parseApply({ eventId: 'e', itemId: 'i', delayMin: 0, expectedVersion: 1 }))).toBe('INVALID_INPUT');
    expect(invalid(() => v.parseApply({ eventId: 'e', itemId: 'i', delayMin: 721, expectedVersion: 1 }))).toBe('INVALID_INPUT');
    expect(invalid(() => v.parseUndo({ eventId: 'e', expectedVersion: '1' }))).toBe('INVALID_INPUT');
  });

  it('accepts good payloads', () => {
    expect(v.parseLoadSample({ timezone: 'Asia/Kolkata' })).toEqual({ timezone: 'Asia/Kolkata' });
    expect(v.parseApply({ eventId: 'e', itemId: 'i', delayMin: 20, expectedVersion: 3 })).toEqual({
      eventId: 'e',
      itemId: 'i',
      delayMin: 20,
      expectedVersion: 3,
    });
  });
});

describe('full late path on the sample event', () => {
  it('+20 on the live item: preview, apply, refresh, undo', async () => {
    const kv = memoryKv();
    const loaded = await store.loadSample(kv, TZ, NOW);
    const before = loaded.event!;
    const live = before.items.find((i) => i.status === 'live')!;

    // Preview (server and the same pure engine the UI runs locally) saves nothing.
    const preview = await store.previewDelay(kv, { eventId: before.id, itemId: live.id, delayMin: 20 });
    const local = replan(before, live.id, 20);
    expect(local).toEqual(preview);
    expect((await store.getState(kv)).event!.version).toBe(1);

    // Apply saves exactly what was previewed.
    const { state, result } = await store.applyDelay(
      kv,
      { eventId: before.id, itemId: live.id, delayMin: 20, expectedVersion: 1 },
      LATER,
    );
    expect(result).toEqual(preview);
    expect(state.behindPlanMin).toBe(20);

    // Impact panel content, in order: missed fixed, people, shortened breaks.
    expect(result.conflicts.map((c) => [c.title, c.missedMin])).toEqual([['Live stream: sponsor Q&A', 10]]);
    const messages = notifyMessages(before, result);
    expect(messages.map((m) => m.ownerName).sort()).toEqual(['Ananya', 'Neha', 'Vikram']);
    const ananya = messages.find((m) => m.ownerName === 'Ananya')!.text;
    expect(ananya).toMatch(/^Hi Ananya, Campus Hack 24 is running late\. Tea break \(Main Hall\) is now \d\d:\d\d–\d\d:\d\d, was \d\d:\d\d–\d\d:\d\d\.$/);
    const neha = messages.find((m) => m.ownerName === 'Neha')!.text;
    expect(neha).toContain('stays fixed at');
    expect(neha).toContain('10 min late');
    expect(shortenedItems(before, result)).toEqual([
      { itemId: 'tea', title: 'Tea break', location: 'Main Hall', oldDurationMin: 30, newDurationMin: 20 },
    ]);

    // "Refresh": a new read returns the saved state.
    const refreshed = await store.getState(kv);
    expect(refreshed.event).toEqual(state.event);
    expect(refreshed.undo).not.toBeNull();
    expect(refreshed.conflicts.map((c) => c.itemId)).toEqual(['stream']);

    // Undo restores the state before Apply.
    const undone = await store.undo(kv, { eventId: before.id, expectedVersion: 2 }, LATER);
    expect(undone.event!.items).toEqual(before.items);
    expect(undone.behindPlanMin).toBe(0);
    expect(undone.conflicts).toEqual([]);
    expect((await store.getState(kv)).event!.items).toEqual(before.items);
  });
});

describe('marking an item live when another is live in the same room', () => {
  it('can mark the earlier one done in the same save', async () => {
    const kv = memoryKv();
    const ev = (await store.loadSample(kv, TZ, NOW)).event!;
    const s = await store.setStatus(
      kv,
      { eventId: ev.id, itemId: 'tea', status: 'live', expectedVersion: 1, alsoDoneItemId: 'workshop' },
      LATER,
    );
    const status = (id: string) => s.event!.items.find((i) => i.id === id)!.status;
    expect([status('tea'), status('workshop')]).toEqual(['live', 'done']);
    expect(s.event!.version).toBe(2);
  });

  it('rejects marking done an item that is not live in the same room', async () => {
    const kv = memoryKv();
    const ev = (await store.loadSample(kv, TZ, NOW)).event!;
    const bad = (alsoDoneItemId: string) =>
      code(store.setStatus(kv, { eventId: ev.id, itemId: 'tea', status: 'live', expectedVersion: 1, alsoDoneItemId }, LATER));
    expect(await bad('sprint1')).toBe('INVALID_INPUT'); // other room, not live
    expect(await bad('checkin')).toBe('INVALID_INPUT'); // done already
    expect(await bad('tea')).toBe('INVALID_INPUT'); // itself
    expect((await store.getState(kv)).event!.version).toBe(1);
  });

  it('only accepts alsoDoneItemId when marking live', () => {
    expect(() =>
      v.parseSetStatus({ eventId: 'e', itemId: 'i', status: 'done', expectedVersion: 1, alsoDoneItemId: 'x' }),
    ).toThrow(AppError);
  });
});
