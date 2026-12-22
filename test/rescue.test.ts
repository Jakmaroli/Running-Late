import { describe, expect, it } from 'vitest';
import { applyReplan, applyRescueOption, buildSampleEvent, currentConflicts, findRescue, replan } from '../src/engine';
import type { EventItem, RunEvent } from '../src/engine';

const NOW = new Date('2026-12-22T06:00:00Z');
const late = (min: number): RunEvent => {
  const e = buildSampleEvent(NOW, 'Asia/Kolkata');
  return applyReplan(e, replan(e, 'workshop', min));
};
const item = (id: string, start: string, dur: number, location: string, extra: Partial<EventItem> = {}): EventItem => ({
  id, title: id, plannedStart: `2026-12-22T${start}:00Z`, durationMin: dur, minDurationMin: dur, ownerName: 'Asha', location,
  dependsOn: [], fixedStart: false, status: 'upcoming', originalStart: `2026-12-22T${start}:00Z`, originalDurationMin: dur, ...extra,
});

describe('findRescue', () => {
  it('returns null when nothing is at risk', () => {
    expect(findRescue(buildSampleEvent(NOW, 'UTC'))).toBeNull();
  });

  it('offers fixes for the sample at +20, and each one really clears the miss', () => {
    const e = late(20);
    const r = findRescue(e)!;
    expect(r.conflict.itemId).toBe('stream');
    expect(r.options.length).toBeGreaterThanOrEqual(2);
    for (const o of r.options) expect(currentConflicts(applyRescueOption(e, o))).toEqual([]);
    const cost = r.options.map((o) => o.disruption);
    expect(cost).toEqual([...cost].sort((a, b) => a - b));
  });

  it('never offers a room that is in use at that time', () => {
    for (const o of findRescue(late(20))!.options) expect(o.patch.location).not.toBe('Lab');
  });

  it('does not suggest cutting an item below half its length', () => {
    expect(findRescue(late(40))!.options.some((o) => o.kind === 'trim')).toBe(false);
  });

  it('does not run an item after a fixed item that depends on it', () => {
    const e: RunEvent = { id: 'e', name: 'E', timezone: 'UTC', items: [
      item('talk', '10:00', 40, 'Hall', { originalDurationMin: 30 }),
      item('stream', '10:30', 30, 'Hall', { fixedStart: true, dependsOn: ['talk'] }),
    ] };
    expect(findRescue(e)!.options.map((o) => o.kind)).toEqual(['trim']);
  });

  it('offers nothing when the live item itself blocks and there is no other room', () => {
    const e: RunEvent = { id: 'e', name: 'E', timezone: 'UTC', items: [
      item('talk', '10:00', 40, 'Hall', { status: 'live', originalDurationMin: 30 }),
      item('stream', '10:30', 30, 'Hall', { fixedStart: true }),
    ] };
    expect(findRescue(e)!.options).toEqual([]);
  });
});

describe('applyRescue on the server', () => {
  it('saves a fix, clears the miss, and can be undone', async () => {
    const { parseRescue } = await import('../src/backend/validate');
    const store = await import('../src/backend/store');
    const data = new Map<string, unknown>();
    const kv = {
      get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
      tryLock: async (k: string) => (data.has(k) ? false : (data.set(k, 1), true)),
      unlock: async (k: string) => void data.delete(k),
      write: async (s: Array<[string, unknown]>, d: string[] = []) => {
        for (const [k, x] of s) data.set(k, structuredClone(x));
        for (const k of d) data.delete(k);
      },
    };
    const first = await store.loadSample(kv, 'UTC', NOW);
    const eventId = first.event!.id;
    const { state } = await store.applyDelay(kv, { eventId, itemId: 'workshop', delayMin: 20, expectedVersion: first.event!.version }, NOW);
    const option = findRescue(state.event!)!.options[0];
    const input = parseRescue({ eventId, optionId: option.id, expectedVersion: state.event!.version });
    const saved = await store.applyRescue(kv, input, NOW);
    expect(saved.state.conflicts).toEqual([]);
    await expect(store.applyRescue(kv, { ...input, expectedVersion: saved.state.event!.version }, NOW)).rejects.toThrow(/no longer works/);
    const undone = await store.undo(kv, { eventId, expectedVersion: saved.state.event!.version }, NOW);
    expect(undone.conflicts).toHaveLength(1);
  });
});
