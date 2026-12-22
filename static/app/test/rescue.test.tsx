// @vitest-environment jsdom
// The rescue flow in the UI, against the real backend logic: a delay makes a fixed item miss its
// time, fixes are offered, "Use this fix" saves one, and Undo brings the miss back.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: {}, ForgeKvsAPIError: class {} }));
vi.mock('@forge/api', () => ({ default: {}, route: (s: TemplateStringsArray) => s.join('') }));

const ctl = vi.hoisted(() => ({ calls: [] as string[] }));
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
  const { applyAndComment, rescueAndComment } = await import('../../../src/backend/apply');
  const { AppError } = await import('../../../src/backend/errors');
  const jira = { addComment: async () => ({ ok: true as const }) };
  const routes: Record<string, (p: unknown) => Promise<unknown>> = {
    getState: () => store.getState(kv),
    setStatus: (p) => store.setStatus(kv, v.parseSetStatus(p), new Date()),
    applyDelay: (p) => applyAndComment(kv, jira, v.parseApply(p), new Date()),
    applyRescue: (p) => rescueAndComment(kv, jira, v.parseRescue(p), new Date()),
    undo: (p) => store.undo(kv, v.parseUndo(p), new Date()),
  };
  return {
    invoke: async (key: string, payload: unknown) => {
      ctl.calls.push(key);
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

beforeEach(async () => {
  data.clear();
  ctl.calls.length = 0;
  const store = await import('../../../src/backend/store');
  await store.loadSample(kv, 'Asia/Kolkata', new Date());
});
afterEach(cleanup);

/** Load the page, run +20 on the live item and apply it: the fixed "Live stream" now misses its start. */
async function applyPlus20() {
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /^Workshop: pitching your hack/ }));
  fireEvent.click(screen.getByRole('button', { name: '+20 min' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
  return screen.findByRole('heading', { name: /Live stream: sponsor Q&A will miss its \d\d:\d\d start by 10 min/ });
}

const fixButtons = () => screen.getAllByRole('button', { name: /^Use this fix:/ });

describe('Rescue', () => {
  it('offers checked fixes after a delay makes a fixed time miss', async () => {
    const heading = await applyPlus20();
    const panel = heading.closest('section')!;
    expect(within(panel).getByText(/checked against every room and dependency/)).toBeTruthy();
    const buttons = fixButtons();
    expect(buttons.length).toBeGreaterThanOrEqual(1);
    expect(buttons.length).toBeLessThanOrEqual(3);
    // Each fix says what it costs, and the first is marked as the least disruptive when there are several.
    expect(within(panel).getAllByText(/./, { selector: '.rescue-cost' })).toHaveLength(buttons.length);
    if (buttons.length > 1) expect(within(panel).getByText('Least disruption')).toBeTruthy();
    expect(screen.getByText(/Next fixed time/)).toBeTruthy();
    expect(screen.getByText(/misses by 10 min/)).toBeTruthy();
  });

  it('"Use this fix" saves the fix, clears the miss and shows the message to send', async () => {
    await applyPlus20();
    const first = fixButtons()[0];
    const fixName = first.getAttribute('aria-label')!.replace('Use this fix: ', '');
    fireEvent.click(first);

    // Saved: the banner says what it achieves and who to tell, and the rescue panel is gone.
    const saved = await screen.findByText(/^Saved\. .* starts on time at \d\d:\d\d\.$/);
    expect(saved).toBeTruthy();
    expect(screen.getByText(/^(Tell .+|Tell the team): “.+”$/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /will miss its/ })).toBeNull();
    expect(screen.queryByText(/misses by/)).toBeNull();
    expect(ctl.calls).toContain('applyRescue');

    // The change is stored: a fresh page shows no miss either, and Undo is offered for the fix.
    cleanup();
    render(<App />);
    const undo = await screen.findByRole('button', { name: 'Undo last change' });
    expect(undo.getAttribute('title')).toContain(fixName);
    expect(screen.queryByRole('heading', { name: /will miss its/ })).toBeNull();
  });

  it('Undo after a fix brings the miss, and its fixes, back', async () => {
    await applyPlus20();
    fireEvent.click(fixButtons()[0]);
    await screen.findByText(/^Saved\./);
    fireEvent.click(screen.getByRole('button', { name: 'Undo last change' }));
    expect(await screen.findByRole('heading', { name: /will miss its \d\d:\d\d start by 10 min/ })).toBeTruthy();
    expect(fixButtons().length).toBeGreaterThanOrEqual(1);
  });

  it('refuses a fix when the plan changed under you, and keeps the panel', async () => {
    await applyPlus20();
    // Someone else saves a change while the page is still showing the old plan.
    const store = await import('../../../src/backend/store');
    const ev = (await store.getState(kv)).event!;
    await store.setStatus(kv, { eventId: ev.id, itemId: 'tea', status: 'live', expectedVersion: ev.version }, new Date());

    fireEvent.click(fixButtons()[0]);
    expect(await screen.findByText(/Someone else changed this event/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /will miss its/ })).toBeTruthy(); // nothing was saved
    expect(screen.queryByText(/^Saved\./)).toBeNull();
    await waitFor(() => expect(fixButtons()[0].hasAttribute('disabled')).toBe(false));
  });

  it('shows no rescue panel while only previewing, and none when no fixed time is at risk', async () => {
    render(<App />);
    expect(screen.queryByRole('heading', { name: /will miss its/ })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /^Workshop: pitching your hack/ }));
    fireEvent.click(screen.getByRole('button', { name: '+20 min' }));
    await screen.findByText(/Preview: \+20 min/);
    expect(screen.queryByRole('button', { name: /^Use this fix:/ })).toBeNull(); // preview is not saved yet
  });
});
