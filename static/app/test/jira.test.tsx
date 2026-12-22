// @vitest-environment jsdom
// Jira comment flow in the UI: what the preview promises, and what Apply reports.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: {}, ForgeKvsAPIError: class {} }));
vi.mock('@forge/api', () => ({ default: {}, route: (s: TemplateStringsArray) => s.join('') }));

const ctl = vi.hoisted(() => ({ jiraFail: new Map<string, string>(), commented: [] as string[] }));
const data = new Map<string, unknown>();
const clone = <T,>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const kv = {
  get: async (k: string) => clone(data.get(k)),
  tryLock: async (k: string) => (data.has(k) ? false : (data.set(k, 1), true)),
  unlock: async (k: string) => void data.delete(k),
  write: async (sets: Array<[string, unknown]>, dels: string[] = []) => {
    for (const [k, v] of sets) data.set(k, clone(v));
    for (const k of dels) data.delete(k);
  },
};

vi.mock('@forge/bridge', async () => {
  const store = await import('../../../src/backend/store');
  const v = await import('../../../src/backend/validate');
  const { applyAndComment } = await import('../../../src/backend/apply');
  const { AppError } = await import('../../../src/backend/errors');
  const jira = {
    addComment: async (key: string) => {
      ctl.commented.push(key);
      const why = ctl.jiraFail.get(key);
      return why ? { ok: false as const, message: why } : { ok: true as const };
    },
  };
  const routes: Record<string, (p: unknown) => Promise<unknown>> = {
    getState: () => store.getState(kv),
    applyDelay: (p) => applyAndComment(kv, jira, v.parseApply(p), new Date()),
    undo: (p) => store.undo(kv, v.parseUndo(p), new Date()),
  };
  return {
    invoke: async (key: string, payload: unknown) => {
      try {
        return { ok: true, data: clone(await routes[key](payload ?? {})) };
      } catch (e) {
        if (e instanceof AppError) return { ok: false, error: { code: e.code, message: e.message } };
        throw e;
      }
    },
    view: { getContext: async () => ({ timezone: 'Asia/Kolkata' }), theme: { enable: async () => undefined } },
  };
});

import App from '../src/App';

const row = (id: string, title: string, start: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  start,
  durationMin: 60,
  minDurationMin: 60,
  location: 'Hall',
  ownerName: 'Asha',
  fixedStart: false,
  dependsOn: [],
  jiraIssueKey: '',
  ...extra,
});

async function seedEvent() {
  const store = await import('../../../src/backend/store');
  const now = new Date();
  const ev = (
    await store.createEvent(
      kv,
      {
        name: 'Tech Fest',
        date: '2026-12-22',
        timezone: 'Asia/Kolkata',
        items: [
          row('talk', 'Opening talk', '2026-12-22T09:00', { jiraIssueKey: 'OPS-1' }),
          row('brk', 'Tea break', '2026-12-22T10:05', { durationMin: 30, minDurationMin: 20, jiraIssueKey: 'OPS-2' }),
          row('key', 'Keynote', '2026-12-22T10:35', { fixedStart: true, jiraIssueKey: 'OPS-3' }),
        ],
      },
      null,
      now,
      'ev-1',
    )
  ).event!;
  await store.setStatus(kv, { eventId: ev.id, itemId: 'talk', status: 'live', expectedVersion: 1 }, now);
}

beforeEach(async () => {
  data.clear();
  ctl.jiraFail.clear();
  ctl.commented.length = 0;
  await seedEvent();
});
afterEach(cleanup);

async function previewPlus20() {
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /^Opening talk/ }));
  fireEvent.click(screen.getByRole('button', { name: '+20 min' }));
  return screen.findByText(/Preview: \+20 min/);
}

describe('Jira comments in the UI', () => {
  it('the preview says which issues will get a comment, and posts nothing yet', async () => {
    await previewPlus20();
    expect(screen.getByText(/will comment on OPS-1, OPS-2, OPS-3 in Jira, as you/)).toBeTruthy();
    expect(ctl.commented).toEqual([]);
  });

  it('Apply comments on every linked issue and says so', async () => {
    await previewPlus20();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Commented on OPS-1, OPS-2, OPS-3 in Jira.')).toBeTruthy();
    expect(ctl.commented).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);
    expect(screen.queryByText(/couldn’t be posted/)).toBeNull();
    expect(screen.queryByText(/Couldn’t comment on/)).toBeNull();
  });

  it('keeps the new plan and names the issue whose comment failed', async () => {
    ctl.jiraFail.set('OPS-2', 'you don’t have permission to comment on it');
    await previewPlus20();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    // The plan is saved: the header shows the delay and Undo is offered.
    expect(await screen.findByText('20 min behind plan')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo last change' })).toBeTruthy();

    // The banner and the panel both name the issue and the reason.
    const banner = await screen.findByText(/The new plan is saved\. Couldn’t comment on: OPS-2 \(you don’t have permission to comment on it\)\./);
    expect(banner).toBeTruthy();
    const panel = screen.getByRole('region', { name: /Applied/ });
    expect(within(panel).getByText('Commented on OPS-1, OPS-3 in Jira.')).toBeTruthy();
    expect(within(panel).getByText(/one comment couldn’t be posted/)).toBeTruthy();
    expect(within(panel).getByText('OPS-2')).toBeTruthy();
  });

  it('shows no Jira line for an event whose items have no issue keys', async () => {
    data.clear();
    const store = await import('../../../src/backend/store');
    await store.loadSample(kv, 'Asia/Kolkata', new Date());
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /^Workshop: pitching your hack/ }));
    fireEvent.click(screen.getByRole('button', { name: '+20 min' }));
    await screen.findByText(/Preview: \+20 min/);
    expect(screen.queryByText(/will comment on/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await screen.findByText('20 min behind plan');
    expect(screen.queryByText(/Commented on/)).toBeNull();
    expect(ctl.commented).toEqual([]);
  });
});
