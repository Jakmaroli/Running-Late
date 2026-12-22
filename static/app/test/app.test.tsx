// @vitest-environment jsdom
// Smoke test of the real UI against the real backend logic, with the Forge
// bridge replaced by an in-memory router.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: {}, ForgeKvsAPIError: class {} }));

const ctl = vi.hoisted(() => ({
  hang: new Set<string>(),
  fail: new Map<string, { code: string; message: string; details?: unknown[] }>(),
}));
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
  const { AppError } = await import('../../../src/backend/errors');
  let idCounter = 0;
  const routes: Record<string, (p: unknown) => Promise<unknown>> = {
    getState: () => store.getState(kv),
    loadSample: (p) => store.loadSample(kv, v.parseLoadSample(p).timezone, new Date()),
    setStatus: (p) => store.setStatus(kv, v.parseSetStatus(p), new Date()),
    previewDelay: (p) => store.previewDelay(kv, v.parsePreview(p)),
    applyDelay: (p) => store.applyDelay(kv, v.parseApply(p), new Date()),
    createEvent: (p) => {
      const { input, replacing } = v.parseCreateEvent(p);
      return store.createEvent(kv, input, replacing, new Date(), `ev-t${++idCounter}`);
    },
    updateEvent: (p) => store.updateEvent(kv, v.parseUpdateEvent(p), new Date()),
    undo: (p) => store.undo(kv, v.parseUndo(p), new Date()),
  };
  return {
    invoke: async (key: string, payload: unknown) => {
      // Simulate a resolver call that never settles.
      if (ctl.hang.has(key)) return new Promise(() => undefined);
      if (ctl.fail.has(key)) return { ok: false, error: ctl.fail.get(key) };
      try {
        return { ok: true, data: clone(await routes[key](payload ?? {})) };
      } catch (e) {
        if (e instanceof AppError) return { ok: false, error: { code: e.code, message: e.message } };
        throw e;
      }
    },
    view: {
      getContext: async () => ({ timezone: 'Asia/Kolkata' }),
      theme: { enable: async () => undefined },
    },
  };
});

import App from '../src/App';

beforeEach(() => {
  data.clear();
  ctl.hang.clear();
  ctl.fail.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('App', () => {
  it('runs the full late path: load sample, +20, preview, apply, refresh, undo', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load sample event' }));

    const workshop = await screen.findByRole('button', { name: /^Workshop: pitching your hack/ });
    expect(screen.getByText('On plan')).toBeTruthy();
    fireEvent.click(workshop);
    fireEvent.click(screen.getByRole('button', { name: '+20 min' }));

    // Preview: nothing saved yet, impact panel in order.
    expect(await screen.findByText(/Preview: \+20 min/)).toBeTruthy();
    expect(screen.getByText('On plan')).toBeTruthy();
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['Fixed times that will be missed', 'People to tell', 'Breaks shortened']);
    expect(screen.getAllByText('10 min late').length).toBeGreaterThan(0);
    expect(screen.getByText(/30 → 20 min/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('20 min behind plan')).toBeTruthy();
    expect(screen.getByText(/Applied: \+20 min/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Copy message' })).toHaveLength(3);

    // Refresh: a fresh mount reads the saved state.
    cleanup();
    render(<App />);
    expect(await screen.findByText('20 min behind plan')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Undo last change' }));
    expect(await screen.findByText('On plan')).toBeTruthy();
  });

  it('shows the message selected when copying is blocked', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('blocked')) },
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load sample event' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Workshop: pitching your hack/ }));
    fireEvent.click(screen.getByRole('button', { name: '+20 min' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    const copy = (await screen.findAllByRole('button', { name: 'Copy message' }))[0];
    await act(async () => {
      fireEvent.click(copy);
    });
    const box = (await screen.findByLabelText(/Copying is blocked here/)) as HTMLTextAreaElement;
    expect(box.value).toMatch(/^Hi /);
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it('asks before leaving two live items in one room', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load sample event' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Tea break/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark live' }));
    expect(screen.getByText(/is still live in Main Hall/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark it done' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Workshop: pitching your hack.*, done/ })).toBeTruthy(),
    );
  });

  it('shows the error screen with Try again when loading never answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    ctl.hang.add('getState');
    render(<App />);
    expect(screen.getByText('Loading your event…')).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(await screen.findByText(/took too long to answer\. Try again\./)).toBeTruthy();
    expect(screen.queryByText('Loading your event…')).toBeNull();

    ctl.hang.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Load sample event' })).toBeTruthy();
  });

  it('says a timed-out save may have gone through and offers Reload', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load sample event' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Workshop: pitching your hack/ }));
    fireEvent.click(screen.getByRole('button', { name: '+20 min' }));
    const apply = await screen.findByRole('button', { name: 'Apply' });

    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    ctl.hang.add('applyDelay');
    fireEvent.click(apply);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(await screen.findByText(/Your change may have gone through\. Reload before trying again\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});