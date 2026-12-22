// @vitest-environment jsdom
// Event form flows, run against the real backend logic with the Forge bridge replaced by an in-memory router.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: {}, ForgeKvsAPIError: class {} }));

const ctl = vi.hoisted(() => ({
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
let calls: string[] = [];

vi.mock('@forge/bridge', async () => {
  const store = await import('../../../src/backend/store');
  const v = await import('../../../src/backend/validate');
  const { AppError } = await import('../../../src/backend/errors');
  let n = 0;
  const routes: Record<string, (p: unknown) => Promise<unknown>> = {
    getState: () => store.getState(kv),
    loadSample: (p) => store.loadSample(kv, v.parseLoadSample(p).timezone, new Date()),
    createEvent: (p) => {
      const { input, replacing } = v.parseCreateEvent(p);
      return store.createEvent(kv, input, replacing, new Date(), `ev-t${++n}`);
    },
    updateEvent: (p) => store.updateEvent(kv, v.parseUpdateEvent(p), new Date()),
  };
  return {
    invoke: async (key: string, payload: unknown) => {
      calls.push(key);
      if (ctl.fail.has(key)) return { ok: false, error: ctl.fail.get(key) };
      try {
        return { ok: true, data: clone(await routes[key](payload ?? {})) };
      } catch (e) {
        if (e instanceof AppError) {
          return { ok: false, error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } };
        }
        throw e;
      }
    },
    view: { getContext: async () => ({ timezone: 'Asia/Kolkata' }), theme: { enable: async () => undefined } },
  };
});

import App from '../src/App';

beforeEach(() => {
  data.clear();
  ctl.fail.clear();
  calls = [];
});
afterEach(cleanup);

const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

async function openNewEventFromEmpty() {
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'New event' }));
  await screen.findByRole('heading', { name: 'New event' });
}

describe('New event', () => {
  it('is offered beside "Load sample event" on the empty state', async () => {
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Load sample event' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New event' })).toBeTruthy();
  });

  it('creates an event from the form and shows it on the timeline', async () => {
    await openNewEventFromEmpty();
    type(screen.getByLabelText('Event name'), 'Robotics Day');
    type(screen.getByLabelText('Title, row 1'), 'Welcome talk');
    type(screen.getByLabelText('Location, row 1'), 'Auditorium');
    type(screen.getByLabelText('Owner, row 1'), 'Priya');
    fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
    type(screen.getByLabelText('Title, row 2'), 'Workshop');
    // A new row starts when the previous one ends, in the same location.
    expect((screen.getByLabelText('Location, row 2') as HTMLInputElement).value).toBe('Auditorium');
    const start1 = (screen.getByLabelText('Start, row 1') as HTMLInputElement).value;
    const start2 = (screen.getByLabelText('Start, row 2') as HTMLInputElement).value;
    expect(start2 > start1).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Create event' }));

    expect(await screen.findByRole('heading', { name: 'Robotics Day' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Welcome talk/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Workshop/ })).toBeTruthy();
    expect(screen.getByText('On plan')).toBeTruthy();
    expect(calls).toContain('createEvent');
  });

  it('shows problems beside the row and does not save', async () => {
    await openNewEventFromEmpty();
    fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
    type(screen.getByLabelText('Title, row 2'), 'Second');
    type(screen.getByLabelText('Minutes, row 2'), 'abc');
    fireEvent.click(screen.getByRole('button', { name: 'Create event' }));

    expect(await screen.findByText('Enter an event name.')).toBeTruthy();
    const rowErrors = document.getElementById('row-err-0')!;
    expect(within(rowErrors).getByText('Enter a title.')).toBeTruthy();
    const row2Errors = document.getElementById('row-err-1')!;
    expect(within(row2Errors).getByText(/Minutes must be a whole number/)).toBeTruthy();
    expect((screen.getByLabelText('Title, row 1') as HTMLInputElement).getAttribute('aria-invalid')).toBe('true');
    expect(calls).not.toContain('createEvent');

    // Fixing a field clears its error straight away.
    type(screen.getByLabelText('Title, row 1'), 'Fixed');
    await waitFor(() => expect(document.getElementById('row-err-0')).toBeNull());
  });

  it('shows server-side row errors beside the row they belong to', async () => {
    await openNewEventFromEmpty();
    type(screen.getByLabelText('Event name'), 'Fest');
    type(screen.getByLabelText('Title, row 1'), 'Opening');
    ctl.fail.set('createEvent', {
      code: 'INVALID_INPUT',
      message: 'Fix the highlighted fields and save again.',
      details: [{ row: 0, field: 'location', message: 'That room is already booked.' }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create event' }));
    const rowErrors = await waitFor(() => {
      const el = document.getElementById('row-err-0');
      if (!el) throw new Error('no row error yet');
      return el;
    });
    expect(within(rowErrors).getByText('That room is already booked.')).toBeTruthy();
    expect(screen.getByText('Fix the highlighted fields and save again.')).toBeTruthy();
    // The form keeps what was typed.
    expect((screen.getByLabelText('Title, row 1') as HTMLInputElement).value).toBe('Opening');
  });

  it('lets people delete a row, and removes it from other rows’ dependencies', async () => {
    await openNewEventFromEmpty();
    type(screen.getByLabelText('Event name'), 'Fest');
    type(screen.getByLabelText('Title, row 1'), 'First');
    fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
    type(screen.getByLabelText('Title, row 2'), 'Second');
    const group = screen.getByRole('group', { name: 'Depends on, row 2' });
    fireEvent.click(within(group).getByRole('checkbox'));
    expect(screen.getByText('1 selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete row 1: First' }));
    expect(screen.queryByLabelText('Title, row 2')).toBeNull();
    expect((screen.getByLabelText('Title, row 1') as HTMLInputElement).value).toBe('Second');
    expect(screen.getByText('None')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create event' }));
    expect(await screen.findByRole('heading', { name: 'Fest' })).toBeTruthy();
  });

  it('reports a dependency loop on every row in it', async () => {
    await openNewEventFromEmpty();
    type(screen.getByLabelText('Event name'), 'Fest');
    type(screen.getByLabelText('Title, row 1'), 'A');
    fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
    type(screen.getByLabelText('Title, row 2'), 'B');
    fireEvent.click(within(screen.getByRole('group', { name: 'Depends on, row 1' })).getByRole('checkbox'));
    fireEvent.click(within(screen.getByRole('group', { name: 'Depends on, row 2' })).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Create event' }));
    expect(await within(await waitFor(() => document.getElementById('row-err-0')!)).findByText(/dependency loop/)).toBeTruthy();
    expect(within(document.getElementById('row-err-1')!).getByText(/dependency loop/)).toBeTruthy();
    expect(calls).not.toContain('createEvent');
  });

  it('warns before replacing the current event and only replaces after confirming', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load sample event' }));
    await screen.findByRole('heading', { name: 'Campus Hack 24' });
    fireEvent.click(screen.getByRole('button', { name: 'New event' }));
    await screen.findByRole('heading', { name: 'New event' });
    expect(screen.getByText(/replaces/)).toBeTruthy();
    expect(screen.getByText('“Campus Hack 24”')).toBeTruthy();

    type(screen.getByLabelText('Event name'), 'My Fest');
    type(screen.getByLabelText('Title, row 1'), 'Opening');
    fireEvent.click(screen.getByRole('button', { name: 'Review and replace' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/can’t be recovered/)).toBeTruthy();
    expect(calls).not.toContain('createEvent'); // nothing is replaced yet

    fireEvent.click(within(dialog).getByRole('button', { name: 'Back to form' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls).not.toContain('createEvent');

    fireEvent.click(screen.getByRole('button', { name: 'Review and replace' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Replace event' }));
    expect(await screen.findByRole('heading', { name: 'My Fest' })).toBeTruthy();
    expect(screen.queryByText('Campus Hack 24')).toBeNull();
  });

  it('does not replace an event that someone else changed after the form was opened', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load sample event' }));
    await screen.findByRole('heading', { name: 'Campus Hack 24' });
    fireEvent.click(screen.getByRole('button', { name: 'New event' }));
    type(await screen.findByLabelText('Event name'), 'My Fest');
    type(screen.getByLabelText('Title, row 1'), 'Opening');
    // Someone else resets the sample (bumping its version) while the form is open.
    const store = await import('../../../src/backend/store');
    await store.loadSample(kv, 'Asia/Kolkata', new Date());
    fireEvent.click(screen.getByRole('button', { name: 'Review and replace' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Replace event' }));
    expect(await screen.findByText(/changed \(or was replaced\) after you opened this form/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'New event' })).toBeTruthy(); // the form is kept
  });
});

describe('Edit event', () => {
  it('edits the name and rows of the current event', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load sample event' }));
    await screen.findByRole('heading', { name: 'Campus Hack 24' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit event' }));
    await screen.findByRole('heading', { name: 'Edit event' });

    const tz = screen.getByLabelText('Timezone') as HTMLInputElement;
    expect(tz.readOnly).toBe(true);
    expect(tz.value).toBe('Asia/Kolkata');
    expect((screen.getByLabelText('Event name') as HTMLInputElement).value).toBe('Campus Hack 24');
    expect(screen.queryByRole('button', { name: 'Review and replace' })).toBeNull();

    type(screen.getByLabelText('Event name'), 'Campus Hack 25');
    // Rename the first row and delete the last one.
    type(screen.getByLabelText('Title, row 1'), 'Check-in (renamed)');
    const rows = document.querySelectorAll('tbody tr:not(.row-errors)').length;
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Delete row ${rows}:`) }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('heading', { name: 'Campus Hack 25' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Check-in \(renamed\)/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Awards & closing/ })).toBeNull();
  });

  it('Cancel leaves the event unchanged', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load sample event' }));
    await screen.findByRole('heading', { name: 'Campus Hack 24' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit event' }));
    type(await screen.findByLabelText('Event name'), 'Something else');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('heading', { name: 'Campus Hack 24' })).toBeTruthy();
    expect(calls).not.toContain('updateEvent');
  });
});
