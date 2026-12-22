import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: {}, ForgeKvsAPIError: class {} }));

import type { Kv } from '../src/backend/kv';
import { eventStatus, findItem, parseWhatIf, whatIfLate, type ReadOnlyKv } from '../src/backend/readonly';
import * as store from '../src/backend/store';
import type { EventInput, ItemInput } from '../src/shared/eventInput';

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
      for (const [k, v] of sets) data.set(k, clone(v));
      for (const k of deletes) data.delete(k);
    },
  };
  return kv;
}

/** A store that can only read, exactly like the agent's. Writing is not even possible to express. */
const readOnly = (kv: Kv): ReadOnlyKv => ({ get: kv.get.bind(kv) });

const NOW = new Date('2026-12-22T10:03:00Z');
const TZ = 'Asia/Kolkata';

async function sampleKv() {
  const kv = memoryKv();
  await store.loadSample(kv, TZ, NOW);
  return kv;
}

describe('get-event-status', () => {
  it('says plainly when there is no event', async () => {
    const res = await eventStatus(readOnly(memoryKv()), NOW);
    expect(res).toEqual({ ok: false, error: expect.stringContaining('No event is loaded') });
  });

  it('reports what is live, that the day is on plan, what is next and nothing at risk', async () => {
    const kv = await sampleKv();
    const res = await eventStatus(readOnly(kv), NOW);
    if (!res.ok) throw new Error(res.error);
    expect(res.event).toEqual({ name: 'Campus Hack 24', timezone: TZ });
    expect(res.summary).toBe('On plan');
    expect(res.minutesBehindPlan).toBe(0);
    expect(res.live).toHaveLength(1);
    expect(res.live[0]).toMatchObject({ title: 'Workshop: pitching your hack', location: 'Main Hall', owner: 'Kavya' });
    expect(res.live[0].minutesLeft).toBe(37); // the sample's live item started 23 min before NOW (rounded down to 5 min), and runs 60
    expect(res.next).toMatchObject({ title: 'Tea break', location: 'Main Hall' });
    expect(res.fixedTimesAtRisk).toEqual([]);
    expect(res.planChanged).toBe(false);
  });

  it('after a +20 delay: 20 min behind, and the fixed live stream is at risk with its owner', async () => {
    const kv = await sampleKv();
    const ev = (await store.getState(kv)).event!;
    await store.applyDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 20, expectedVersion: ev.version }, NOW);
    const res = await eventStatus(readOnly(kv), NOW);
    if (!res.ok) throw new Error(res.error);
    expect(res.summary).toBe('20 min behind plan');
    expect(res.minutesBehindPlan).toBe(20);
    expect(res.fixedTimesAtRisk).toHaveLength(1);
    expect(res.fixedTimesAtRisk[0]).toMatchObject({ title: 'Live stream: sponsor Q&A', wouldStartMinutesLate: 10, owner: 'Neha' });
    expect(res.fixedTimesAtRisk[0].reason).toContain('Sponsor tech talk');
    // The live item now runs 20 min longer, so 20 more minutes are left than before.
    expect(res.live[0].minutesLeft).toBe(57);
  });
});

describe('what-if-late', () => {
  it('effect and rescue options for +20 on the live item, found by part of its name', async () => {
    const kv = await sampleKv();
    const res = await whatIfLate(readOnly(kv), { item: 'workshop', minutes: 20 });
    if (!res.ok) throw new Error(res.error);
    expect(res.scenario).toBe('Workshop: pitching your hack runs 20 min late');
    const moved = res.effect.itemsThatMove.map((m) => m.title);
    expect(moved).toEqual(expect.arrayContaining(['Workshop: pitching your hack', 'Tea break', 'Sponsor tech talk']));
    expect(res.effect.shortened).toEqual([{ title: 'Tea break', from: '30 min', to: '20 min' }]);
    expect(res.effect.fixedTimesMissed).toHaveLength(1);
    expect(res.effect.fixedTimesMissed[0]).toMatchObject({ title: 'Live stream: sponsor Q&A', wouldStartMinutesLate: 10 });
    expect(res.effect.peopleToTell).toEqual(expect.arrayContaining(['Ananya', 'Vikram', 'Neha']));
    expect(res.rescueOptions.length).toBeGreaterThanOrEqual(1);
    for (const o of res.rescueOptions) {
      expect(o.title).toBeTruthy();
      expect(o.whatItAchieves).toMatch(/starts on time/);
      expect(o.whatItCosts).toBeTruthy();
      expect(o.message).toMatch(/^Hi /);
    }
    expect(res.planChanged).toBe(false);
  });

  it('gives no rescue options and no misses for a delay the gaps absorb', async () => {
    const kv = await sampleKv();
    const res = await whatIfLate(readOnly(kv), { item: 'Workshop', minutes: 5 });
    if (!res.ok) throw new Error(res.error);
    expect(res.effect.fixedTimesMissed).toEqual([]);
    expect(res.rescueOptions).toEqual([]);
    // There is no gap after the workshop, so the tea break shortens by the 5 minutes instead of moving on.
    expect(res.effect.itemsThatMove.map((m) => m.title)).toEqual(['Workshop: pitching your hack', 'Tea break']);
    expect(res.effect.shortened).toEqual([{ title: 'Tea break', from: '30 min', to: '25 min' }]);
  });

  it('answers the same as the real flow would, without saving', async () => {
    const kv = await sampleKv();
    const before = JSON.stringify([...kv.data.entries()]);
    const res = await whatIfLate(readOnly(kv), { item: 'workshop', minutes: 20 });
    expect(res.ok).toBe(true);
    expect(JSON.stringify([...kv.data.entries()])).toBe(before);
    // And the real thing really would have those effects.
    const ev = (await store.getState(kv)).event!;
    const real = await store.applyDelay(kv, { eventId: ev.id, itemId: 'workshop', delayMin: 20, expectedVersion: ev.version }, NOW);
    if (!res.ok) throw new Error(res.error);
    expect(real.result.conflicts.map((c) => c.title)).toEqual(res.effect.fixedTimesMissed.map((m) => m.title));
  });

  it('explains instead of guessing when the item is unknown, ambiguous, done or the event is missing', async () => {
    const kv = await sampleKv();
    const r = readOnly(kv);
    const unknown = await whatIfLate(r, { item: 'karaoke', minutes: 10 });
    expect(unknown).toEqual({ ok: false, error: expect.stringContaining('No item matches “karaoke”') });
    const ambiguous = await whatIfLate(r, { item: 'hacking sprint', minutes: 10 });
    expect(ambiguous).toEqual({ ok: false, error: expect.stringMatching(/matches more than one item: Hacking sprint 1; Hacking sprint 2/) });
    const done = await whatIfLate(r, { item: 'check-in', minutes: 10 });
    expect(done).toEqual({ ok: false, error: expect.stringContaining('already done') });
    expect(await whatIfLate(readOnly(memoryKv()), { item: 'x', minutes: 5 })).toEqual({
      ok: false,
      error: expect.stringContaining('No event is loaded'),
    });
  });

  it('finds an item by exact id or exact title even when a longer title contains it', async () => {
    const kv = await sampleKv();
    const event = (await store.getState(kv)).event!;
    expect(findItem(event, 'tea')).toMatchObject({ item: { id: 'tea' } });
    expect(findItem(event, 'Dinner')).toMatchObject({ item: { id: 'dinner' } });
    expect(findItem(event, '  ')).toEqual({ error: 'Say which item you mean.' });
  });
});

describe('inputs from the model are checked', () => {
  it('accepts whole minutes, including numeric text', () => {
    expect(parseWhatIf({ item: 'Workshop', minutes: 20 })).toEqual({ item: 'Workshop', minutes: 20 });
    expect(parseWhatIf({ item: ' Workshop ', minutes: '15' })).toEqual({ item: 'Workshop', minutes: 15 });
  });

  it('rejects anything else with a clear message', () => {
    const bad = (p: unknown) => parseWhatIf(p) as { error: string };
    expect(bad({ minutes: 20 }).error).toMatch(/which item/);
    expect(bad({ item: '', minutes: 20 }).error).toMatch(/which item/);
    expect(bad({ item: 'x'.repeat(81), minutes: 20 }).error).toMatch(/too long/);
    for (const minutes of [0, -5, 2.5, 721, 'soon', '12abc', null, undefined, NaN, {}]) {
      expect(bad({ item: 'Workshop', minutes }).error).toMatch(/whole number from 1 to 720/);
    }
    expect(bad(null).error).toMatch(/which item/);
    expect(bad('Workshop').error).toMatch(/which item/);
  });
});

describe('the agent cannot change the plan', () => {
  it('works against a store that throws on any write, lock or delete', async () => {
    const real = await sampleKv();
    const trap = {
      get: real.get.bind(real),
      write: () => {
        throw new Error('write attempted');
      },
      tryLock: () => {
        throw new Error('lock attempted');
      },
      unlock: () => {
        throw new Error('unlock attempted');
      },
    };
    const before = JSON.stringify([...real.data.entries()]);
    expect((await eventStatus(trap, NOW)).ok).toBe(true);
    expect((await whatIfLate(trap, { item: 'workshop', minutes: 20 })).ok).toBe(true);
    expect(JSON.stringify([...real.data.entries()])).toBe(before);
  });

  it('the read-only module never imports a way to write', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/backend/readonly.ts'), 'utf8');
    const imports = src.split('\n').filter((l) => l.startsWith('import'));
    // It may use the store only for two key names, and never the functions that save.
    expect(imports.join('\n')).toMatch(/import \{ ACTIVE_KEY, eventKey \} from '\.\/store'/);
    expect(src).not.toMatch(/\.(write|tryLock|unlock)\(/);
    expect(src).not.toMatch(/forgeKv|@forge\/kvs|@forge\/api/);
  });
});

describe('manifest', () => {
  const manifest = readFileSync(resolve(process.cwd(), 'manifest.yml'), 'utf8');

  it('declares exactly two actions, both read-only GET', () => {
    const keys = [...manifest.matchAll(/^    - key: ([\w-]+)\n      name: .*\n      function: /gm)].map((m) => m[1]);
    expect(keys).toEqual(['get-event-status', 'what-if-late']);
    const verbs = [...manifest.matchAll(/actionVerb: (\w+)/g)].map((m) => m[1]);
    expect(verbs).toEqual(['GET', 'GET']);
    expect(manifest).not.toMatch(/actionVerb: (CREATE|UPDATE|DELETE|TRIGGER)/);
  });

  it('gives the agent only those two actions', () => {
    const block = /actions:\n((?:        - .+\n)+)/.exec(manifest)![1];
    expect(block.trim().split('\n').map((l) => l.replace(/^\s*- /, ''))).toEqual(['get-event-status', 'what-if-late']);
  });

  it('adds no permission: the scopes are the same two as before', () => {
    const scopes = /scopes:\n((?:    - .+\n)+)/.exec(manifest)![1].trim().split('\n').map((l) => l.replace(/^\s*- /, ''));
    expect(scopes).toEqual(['storage:app', 'write:jira-work']);
  });

  it('points each action at a real exported function', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/rovo.ts'), 'utf8');
    for (const fn of ['getEventStatus', 'whatIfLateAction']) {
      expect(manifest).toContain(`handler: rovo.${fn}`);
      expect(src).toMatch(new RegExp(`export async function ${fn}\\(`));
    }
  });

  it('keeps every action description within the 255 characters Forge allows', () => {
    for (const m of manifest.matchAll(/description: >-\n((?:        .+\n)+)/g)) {
      expect(m[1].replace(/\s+/g, ' ').trim().length).toBeLessThanOrEqual(255);
    }
  });
});

// Keep the helper types honest.
export type _Types = EventInput | ItemInput;
