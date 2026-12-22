import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: {}, ForgeKvsAPIError: class {} }));
// jira.ts imports the Forge API; these tests use a fake Jira, so stub the real one.
vi.mock('@forge/api', () => ({ default: {}, route: (s: TemplateStringsArray) => s.join('') }));

import { applyAndComment } from '../src/backend/apply';
import { describeStatus, MAX_COMMENTS, postComments, toAdf, type Jira } from '../src/backend/jira';
import type { Kv } from '../src/backend/kv';
import * as store from '../src/backend/store';
import { buildIssueComments, replan } from '../src/engine';
import { eventToInput, type EventInput, type ItemInput } from '../src/shared/eventInput';

function memoryKv() {
  const data = new Map<string, unknown>();
  const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
  const kv: Kv = {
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

/** Talk (live, OPS-1) -> Break (shrinkable, OPS-2) -> Keynote (fixed, OPS-3) -> Wrap-up (no issue). */
function eventInput(): EventInput {
  return {
    name: 'Tech Fest',
    date: '2026-12-22',
    timezone: TZ,
    items: [
      row({ id: 'talk', title: 'Opening talk', start: '2026-12-22T09:00', jiraIssueKey: 'OPS-1' }),
      row({ id: 'brk', title: 'Tea break', start: '2026-12-22T10:05', durationMin: 30, minDurationMin: 20, jiraIssueKey: 'OPS-2' }),
      row({ id: 'key', title: 'Keynote', start: '2026-12-22T10:35', fixedStart: true, jiraIssueKey: 'OPS-3' }),
      row({ id: 'wrap', title: 'Wrap-up', start: '2026-12-22T11:35' }),
    ],
  };
}

async function seed(kv: Kv, input = eventInput()) {
  const ev = (await store.createEvent(kv, input, null, NOW, 'ev-1')).event!;
  // Make the talk live so a delay on it overruns.
  return (await store.setStatus(kv, { eventId: ev.id, itemId: 'talk', status: 'live', expectedVersion: 1 }, NOW)).event!;
}

function fakeJira(behaviour: (key: string) => { ok: true } | { ok: false; message: string } | 'throw') {
  const calls: Array<{ key: string; lines: string[] }> = [];
  const jira: Jira = {
    async addComment(key, lines) {
      calls.push({ key, lines });
      const b = behaviour(key);
      if (b === 'throw') throw new Error('network down');
      return b;
    },
  };
  return { jira, calls };
}

describe('buildIssueComments', () => {
  it('comments on each linked item that moved, with old time, new time and reason', async () => {
    const ev = await seed(memoryKv());
    const result = replan(ev, 'talk', 20);
    const comments = buildIssueComments(ev, result);
    expect(comments.map((c) => c.issueKey)).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);

    const talk = comments[0];
    expect(talk.lines[0]).toBe('Tech Fest is running late.');
    expect(talk.lines[1]).toBe('Opening talk: was Tue 22 Dec 09:00–10:00, now ends later: Tue 22 Dec 09:00–10:20.');
    expect(talk.lines.at(-1)).toBe('Reason: “Opening talk” is running 20 min late.');

    const tea = comments[1].lines[1];
    expect(tea).toBe('Tea break: was Tue 22 Dec 10:05–10:35, now Tue 22 Dec 10:20–10:40 (shortened by 10 min).');
  });

  it('warns on an issue linked to a fixed item that will be missed', async () => {
    const ev = await seed(memoryKv());
    const result = replan(ev, 'talk', 20);
    const keynote = buildIssueComments(ev, result).find((c) => c.issueKey === 'OPS-3')!;
    expect(keynote.lines[1]).toMatch(/^Keynote: fixed at 10:35, but it may start 5 min late \(.*Tea break.* now holds Hall until 10:40\)\.$/);
  });

  it('skips items without an issue key, and returns nothing if no changed item has one', async () => {
    const input = eventInput();
    input.items.forEach((i) => (i.jiraIssueKey = ''));
    const kv = memoryKv();
    const ev = await seed(kv, input);
    expect(buildIssueComments(ev, replan(ev, 'talk', 20))).toEqual([]);
    // A 5-minute delay is absorbed by the gap before the break, so only the talk's own issue is commented on.
    const ev2 = await seed(memoryKv());
    expect(buildIssueComments(ev2, replan(ev2, 'talk', 5)).map((c) => c.issueKey)).toEqual(['OPS-1']);
  });

  it('merges items that share one issue into a single comment', async () => {
    const input = eventInput();
    input.items[1].jiraIssueKey = 'OPS-1';
    const ev = await seed(memoryKv(), input);
    const comments = buildIssueComments(ev, replan(ev, 'talk', 20));
    expect(comments.map((c) => c.issueKey)).toEqual(['OPS-1', 'OPS-3']);
    const merged = comments[0];
    expect(merged.itemIds).toEqual(['talk', 'brk']);
    expect(merged.lines.filter((l) => l.startsWith('Reason:'))).toHaveLength(1);
  });

  it('says "starting" when an upcoming item that has not begun is late', async () => {
    const kv = memoryKv();
    const ev = (await store.createEvent(kv, eventInput(), null, NOW, 'ev-1')).event!; // nothing live
    const comments = buildIssueComments(ev, replan(ev, 'talk', 15));
    expect(comments[0].lines.at(-1)).toBe('Reason: “Opening talk” is starting 15 min late.');
    expect(comments[0].lines[1]).toContain('was Tue 22 Dec 09:00–10:00, now Tue 22 Dec 09:15–10:15');
  });

  it('shows both days when an item moves across midnight', async () => {
    const input: EventInput = {
      name: 'Night',
      date: '2026-12-22',
      timezone: TZ,
      items: [row({ id: 'a', title: 'Hack', start: '2026-12-22T22:00', durationMin: 115, minDurationMin: 115, jiraIssueKey: 'OPS-9' })],
    };
    const kv = memoryKv();
    const ev = (await store.createEvent(kv, input, null, NOW, 'ev-1')).event!;
    const live = (await store.setStatus(kv, { eventId: ev.id, itemId: 'a', status: 'live', expectedVersion: 1 }, NOW)).event!;
    const line = buildIssueComments(live, replan(live, 'a', 10))[0].lines[1];
    expect(line).toBe('Hack: was Tue 22 Dec 22:00–23:55, now ends later: Tue 22 Dec 22:00 – Wed 23 Dec 00:05.');
  });

  it('builds a valid Atlassian document with a bold first line', () => {
    const adf = toAdf(['One', 'Two']);
    expect(adf).toEqual({
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'One', marks: [{ type: 'strong' }] }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Two' }] },
      ],
    });
  });
});

describe('postComments', () => {
  const c = (key: string) => ({ issueKey: key, itemIds: [], lines: ['x'] });

  it('reports which issues succeeded and which failed, never throwing', async () => {
    const { jira, calls } = fakeJira((k) =>
      k === 'OPS-2' ? { ok: false, message: describeStatus(403) } : k === 'OPS-3' ? 'throw' : { ok: true },
    );
    const res = await postComments(jira, [c('OPS-1'), c('OPS-2'), c('OPS-3')]);
    expect(calls.map((x) => x.key)).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);
    expect(res.posted).toEqual(['OPS-1']);
    expect(res.failed).toEqual([
      { issueKey: 'OPS-2', message: 'you don’t have permission to comment on it' },
      { issueKey: 'OPS-3', message: 'Jira couldn’t be reached' },
    ]);
  });

  it('caps the number of issues commented on in one Apply', async () => {
    const many = Array.from({ length: MAX_COMMENTS + 3 }, (_, i) => c(`OPS-${i + 1}`));
    const { jira, calls } = fakeJira(() => ({ ok: true }));
    const res = await postComments(jira, many);
    expect(calls).toHaveLength(MAX_COMMENTS);
    expect(res.posted).toHaveLength(MAX_COMMENTS);
    expect(res.failed.map((f) => f.issueKey)).toEqual(['OPS-21', 'OPS-22', 'OPS-23']);
  });

  it('describes common failures in plain language', () => {
    expect(describeStatus(401)).toMatch(/permission/);
    expect(describeStatus(404)).toMatch(/wasn’t found/);
    expect(describeStatus(429)).toMatch(/rate limiting/);
    expect(describeStatus(500)).toBe('Jira returned an error (500)');
  });
});

describe('applyAndComment', () => {
  it('saves the plan, then comments on every linked issue', async () => {
    const kv = memoryKv();
    const ev = await seed(kv);
    const { jira, calls } = fakeJira(() => ({ ok: true }));
    const res = await applyAndComment(kv, jira, { eventId: ev.id, itemId: 'talk', delayMin: 20, expectedVersion: ev.version }, NOW);
    expect(res.state.event!.version).toBe(ev.version + 1);
    expect(res.comments).toEqual({ posted: ['OPS-1', 'OPS-2', 'OPS-3'], failed: [] });
    expect(calls).toHaveLength(3);
  });

  it('keeps the new plan when a comment fails, and names the issue that failed', async () => {
    const kv = memoryKv();
    const ev = await seed(kv);
    const { jira } = fakeJira((k) => (k === 'OPS-2' ? { ok: false, message: describeStatus(404) } : { ok: true }));
    const res = await applyAndComment(kv, jira, { eventId: ev.id, itemId: 'talk', delayMin: 20, expectedVersion: ev.version }, NOW);
    expect(res.comments.posted).toEqual(['OPS-1', 'OPS-3']);
    expect(res.comments.failed).toEqual([{ issueKey: 'OPS-2', message: 'it wasn’t found, or you can’t see it' }]);
    const saved = (await store.getState(kv)).event!;
    expect(saved.version).toBe(ev.version + 1);
    expect(saved.items.find((i) => i.id === 'brk')!.durationMin).toBe(20); // the plan really changed
    expect((await store.getState(kv)).undo).not.toBeNull(); // and can be undone
  });

  it('keeps the new plan even if Jira throws for every issue', async () => {
    const kv = memoryKv();
    const ev = await seed(kv);
    const { jira } = fakeJira(() => 'throw');
    const res = await applyAndComment(kv, jira, { eventId: ev.id, itemId: 'talk', delayMin: 20, expectedVersion: ev.version }, NOW);
    expect(res.comments.posted).toEqual([]);
    expect(res.comments.failed.map((f) => f.issueKey)).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);
    expect((await store.getState(kv)).event!.version).toBe(ev.version + 1);
  });

  it('posts nothing if the save itself is rejected', async () => {
    const kv = memoryKv();
    const ev = await seed(kv);
    const { jira, calls } = fakeJira(() => ({ ok: true }));
    await expect(
      applyAndComment(kv, jira, { eventId: ev.id, itemId: 'talk', delayMin: 20, expectedVersion: 1 }, NOW),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(calls).toEqual([]);
  });

  it('posts nothing for an event with no issue keys', async () => {
    const kv = memoryKv();
    const sample = (await store.loadSample(kv, TZ, NOW)).event!;
    const { jira, calls } = fakeJira(() => ({ ok: true }));
    const res = await applyAndComment(kv, jira, { eventId: sample.id, itemId: 'workshop', delayMin: 20, expectedVersion: 1 }, NOW);
    expect(res.comments).toEqual({ posted: [], failed: [] });
    expect(calls).toEqual([]);
  });

  it('round-trips issue keys through the edit form', async () => {
    const kv = memoryKv();
    const ev = await seed(kv);
    const form = eventToInput(ev);
    expect(form.items.map((i) => i.jiraIssueKey)).toEqual(['OPS-1', 'OPS-2', 'OPS-3', '']);
  });
});
