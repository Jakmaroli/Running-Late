import { describe, expect, it } from 'vitest';
import { applyReplan, EventItem, replan, ReplanError, RunEvent } from '../src/engine';

// All times are on 22 Dec 2026 in India (+05:30) unless stated.
const T = (hhmm: string, day = '2026-12-22') => `${day}T${hhmm}:00+05:30`;

let seq = 0;
function item(p: Partial<EventItem> & { title: string; start: string; dur: number }): EventItem {
  seq += 1;
  return {
    id: p.id ?? `i${seq}`,
    title: p.title,
    plannedStart: p.start,
    durationMin: p.dur,
    minDurationMin: p.minDurationMin ?? p.dur,
    ownerName: p.ownerName ?? `Owner ${p.title}`,
    location: p.location ?? '',
    dependsOn: p.dependsOn ?? [],
    fixedStart: p.fixedStart ?? false,
    status: p.status ?? 'upcoming',
    jiraIssueKey: p.jiraIssueKey,
  };
}

function ev(items: EventItem[]): RunEvent {
  return { id: 'e1', name: 'Test', timezone: 'Asia/Kolkata', items };
}

const startOf = (r: ReturnType<typeof replan>, id: string) =>
  r.schedule.find((s) => s.itemId === id)!.start;
const iso = (s: string) => new Date(s).toISOString();

function catchError(fn: () => unknown): ReplanError {
  try {
    fn();
  } catch (e) {
    return e as ReplanError;
  }
  throw new Error('expected an error');
}

describe('replan', () => {
  it('no delay changes nothing', () => {
    const e = ev([
      item({ id: 'a', title: 'A', start: T('09:00'), dur: 60, location: 'Hall' }),
      item({ id: 'b', title: 'B', start: T('10:00'), dur: 60, location: 'Hall' }),
    ]);
    const r = replan(e, 'a', 0);
    expect(r.changes).toEqual([]);
    expect(r.conflicts).toEqual([]);
    expect(r.notify).toEqual([]);
  });

  it('an idle gap absorbs all of the delay', () => {
    const e = ev([
      item({ id: 'a', title: 'A', start: T('09:00'), dur: 60, location: 'Hall', status: 'live' }),
      item({ id: 'b', title: 'B', start: T('10:15'), dur: 60, location: 'Hall' }),
    ]);
    const r = replan(e, 'a', 10);
    expect(r.changes.map((c) => c.itemId)).toEqual(['a']);
    expect(startOf(r, 'b')).toBe(iso(T('10:15')));
    expect(r.notify).toEqual([]);
  });

  it('a gap absorbs part, then a flexible break shrinks, so the next talk keeps its time', () => {
    const e = ev([
      item({ id: 'talk1', title: 'Talk 1', start: T('09:00'), dur: 60, location: 'Hall', status: 'live' }),
      item({ id: 'lunch', title: 'Lunch', start: T('10:05'), dur: 60, minDurationMin: 30, location: 'Hall', ownerName: 'Priya' }),
      item({ id: 'talk2', title: 'Talk 2', start: T('11:05'), dur: 60, location: 'Hall' }),
    ]);
    const r = replan(e, 'talk1', 20); // 5 min gap + 15 min shrink
    const lunch = r.changes.find((c) => c.itemId === 'lunch')!;
    expect(lunch.newStart).toBe(iso(T('10:20')));
    expect(lunch.newDurationMin).toBe(45);
    expect(lunch.absorbedMin).toBe(15);
    expect(r.absorbed).toEqual([{ itemId: 'lunch', minutes: 15 }]);
    expect(startOf(r, 'talk2')).toBe(iso(T('11:05')));
    expect(r.notify).toEqual([{ ownerName: 'Priya', itemIds: ['lunch'] }]);
  });

  it('a break cannot shrink below its minimum; the rest of the delay flows on', () => {
    const e = ev([
      item({ id: 'a', title: 'A', start: T('09:00'), dur: 60, location: 'Hall', status: 'live' }),
      item({ id: 'brk', title: 'Break', start: T('10:00'), dur: 30, minDurationMin: 20, location: 'Hall' }),
      item({ id: 'c', title: 'C', start: T('10:30'), dur: 60, location: 'Hall' }),
    ]);
    const r = replan(e, 'a', 25);
    const brk = r.changes.find((c) => c.itemId === 'brk')!;
    expect(brk.newDurationMin).toBe(20);
    expect(startOf(r, 'c')).toBe(iso(T('10:45')));
  });

  it('a fixed item never moves and is flagged with the minutes missed and why', () => {
    const e = ev([
      item({ id: 'hack', title: 'Hacking', start: T('09:00'), dur: 120, location: 'Lab', status: 'live' }),
      item({ id: 'demo', title: 'Demos', start: T('11:00'), dur: 60, location: 'Lab', ownerName: 'Arjun' }),
      item({ id: 'judge', title: 'Judging', start: T('12:00'), dur: 60, location: 'Hall', fixedStart: true, dependsOn: ['demo'], ownerName: 'Meera' }),
      item({ id: 'after', title: 'Awards', start: T('13:00'), dur: 30, location: 'Hall' }),
    ]);
    const r = replan(e, 'hack', 20);
    expect(startOf(r, 'demo')).toBe(iso(T('11:20')));
    expect(startOf(r, 'judge')).toBe(iso(T('12:00')));
    expect(startOf(r, 'after')).toBe(iso(T('13:00'))); // anchored behind the fixed item
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0]).toMatchObject({ itemId: 'judge', missedMin: 20, causeItemId: 'demo' });
    expect(r.conflicts[0].reason).toContain('12:20');
    expect(r.notify.map((n) => n.ownerName).sort()).toEqual(['Arjun', 'Meera']);
  });

  it('a late fixed item overruns without moving its start', () => {
    const e = ev([
      item({ id: 'key', title: 'Keynote', start: T('09:00'), dur: 60, location: 'Hall', fixedStart: true }),
      item({ id: 'b', title: 'B', start: T('10:00'), dur: 30, location: 'Hall' }),
    ]);
    const r = replan(e, 'key', 10);
    expect(startOf(r, 'key')).toBe(iso(T('09:00')));
    expect(r.schedule.find((s) => s.itemId === 'key')!.end).toBe(iso(T('10:10')));
    expect(startOf(r, 'b')).toBe(iso(T('10:10')));
  });

  it('parallel tracks in other rooms with no dependency are unaffected', () => {
    const e = ev([
      item({ id: 'a1', title: 'A1', start: T('09:00'), dur: 60, location: 'Room A', status: 'live' }),
      item({ id: 'a2', title: 'A2', start: T('10:00'), dur: 60, location: 'Room A' }),
      item({ id: 'b1', title: 'B1', start: T('09:00'), dur: 60, location: 'Room B', status: 'live' }),
      item({ id: 'b2', title: 'B2', start: T('10:00'), dur: 60, location: 'Room B' }),
    ]);
    const r = replan(e, 'a1', 15);
    expect(startOf(r, 'a2')).toBe(iso(T('10:15')));
    expect(startOf(r, 'b1')).toBe(iso(T('09:00')));
    expect(startOf(r, 'b2')).toBe(iso(T('10:00')));
    expect(r.changes.map((c) => c.itemId).sort()).toEqual(['a1', 'a2']);
  });

  it('delay passes through a shared location even without a dependency', () => {
    const e = ev([
      item({ id: 'w', title: 'Workshop', start: T('14:00'), dur: 60, location: 'Seminar Hall', status: 'live' }),
      item({ id: 'q', title: 'Quiz', start: T('15:00'), dur: 45, location: 'seminar hall ', ownerName: 'Ravi' }),
    ]);
    const r = replan(e, 'w', 10);
    expect(startOf(r, 'q')).toBe(iso(T('15:10')));
    expect(r.notify).toEqual([{ ownerName: 'Ravi', itemIds: ['q'] }]);
  });

  it('delay passes through a dependency across rooms', () => {
    const e = ev([
      item({ id: 'setup', title: 'Setup', start: T('08:00'), dur: 60, location: 'Lab', status: 'live' }),
      item({ id: 'open', title: 'Opening', start: T('09:00'), dur: 30, location: 'Hall', dependsOn: ['setup'] }),
    ]);
    const r = replan(e, 'setup', 15);
    expect(startOf(r, 'open')).toBe(iso(T('09:15')));
  });

  it('done items never change', () => {
    const e = ev([
      item({ id: 'd', title: 'Done thing', start: T('10:00'), dur: 30, location: 'Hall', status: 'done', dependsOn: ['x'] }),
      item({ id: 'x', title: 'X', start: T('09:00'), dur: 60, location: 'Lab', status: 'live' }),
    ]);
    const r = replan(e, 'x', 30);
    expect(r.changes.map((c) => c.itemId)).toEqual(['x']);
    expect(catchError(() => replan(e, 'd', 5)).code).toBe('ITEM_DONE');
  });

  it('rejects a dependency cycle with a clear error', () => {
    const e = ev([
      item({ id: 'a', title: 'A', start: T('09:00'), dur: 30, dependsOn: ['c'] }),
      item({ id: 'b', title: 'B', start: T('10:00'), dur: 30, dependsOn: ['a'] }),
      item({ id: 'c', title: 'C', start: T('11:00'), dur: 30, dependsOn: ['b'] }),
    ]);
    const err = catchError(() => replan(e, 'a', 5));
    expect(err).toBeInstanceOf(ReplanError);
    expect(err.code).toBe('CYCLE');
    expect(err.message).toMatch(/Dependency cycle: "A" → "B" → "C" → "A"|"B" → "C" → "A" → "B"|"C" → "A" → "B" → "C"/);
  });

  it('rejects a dependency that contradicts the room order', () => {
    const e = ev([
      item({ id: 'a', title: 'A', start: T('09:00'), dur: 30, location: 'Hall', dependsOn: ['b'] }),
      item({ id: 'b', title: 'B', start: T('10:00'), dur: 30, location: 'Hall' }),
    ]);
    expect(catchError(() => replan(e, 'a', 5)).message).toMatch(/contradict the room order/);
  });

  it('handles a schedule that crosses midnight', () => {
    const e = ev([
      item({ id: 'late', title: 'Night hacking', start: T('22:00'), dur: 120, location: 'Lab', status: 'live' }),
      item({ id: 'snack', title: 'Midnight snack', start: T('00:00', '2026-12-23'), dur: 30, minDurationMin: 15, location: 'Lab' }),
      item({ id: 'check', title: 'Check-in', start: T('00:30', '2026-12-23'), dur: 30, location: 'Lab' }),
    ]);
    const r = replan(e, 'late', 25);
    const snack = r.changes.find((c) => c.itemId === 'snack')!;
    expect(snack.newStart).toBe(iso(T('00:25', '2026-12-23')));
    expect(snack.newDurationMin).toBe(15);
    expect(startOf(r, 'check')).toBe(iso(T('00:40', '2026-12-23')));
  });

  it('an upcoming flexible item that starts late shifts whole', () => {
    const e = ev([
      item({ id: 'a', title: 'A', start: T('09:00'), dur: 30, location: 'Hall' }),
      item({ id: 'b', title: 'B', start: T('09:30'), dur: 30, location: 'Hall' }),
    ]);
    const r = replan(e, 'a', 10);
    expect(startOf(r, 'a')).toBe(iso(T('09:10')));
    expect(startOf(r, 'b')).toBe(iso(T('09:40')));
  });

  it('rejects bad input', () => {
    const base = [item({ id: 'a', title: 'A', start: T('09:00'), dur: 30 })];
    expect(catchError(() => replan(ev(base), 'nope', 5)).code).toBe('UNKNOWN_ITEM');
    expect(catchError(() => replan(ev(base), 'a', -5)).code).toBe('INVALID_INPUT');
    expect(catchError(() => replan({ ...ev(base), timezone: 'Mars/Base' }, 'a', 5)).code).toBe('INVALID_TIMEZONE');
    const noOffset = [item({ id: 'a', title: 'A', start: '2026-12-22T09:00:00', dur: 30 })];
    expect(catchError(() => replan(ev(noOffset), 'a', 5)).code).toBe('INVALID_TIME');
    const badDep = [item({ id: 'a', title: 'A', start: T('09:00'), dur: 30, dependsOn: ['ghost'] })];
    expect(catchError(() => replan(ev(badDep), 'a', 5)).code).toBe('UNKNOWN_DEPENDENCY');
  });

  it('applyReplan writes new starts and durations and leaves others untouched', () => {
    const e = ev([
      item({ id: 'a', title: 'A', start: T('09:00'), dur: 60, location: 'Hall', status: 'live' }),
      item({ id: 'brk', title: 'Break', start: T('10:00'), dur: 30, minDurationMin: 15, location: 'Hall' }),
      item({ id: 'c', title: 'C', start: T('10:30'), dur: 30, location: 'Hall' }),
    ]);
    const r = replan(e, 'a', 10);
    const next = applyReplan(e, r);
    expect(next.items[0].durationMin).toBe(70);
    expect(next.items[1]).toMatchObject({ plannedStart: iso(T('10:10')), durationMin: 20 });
    expect(next.items[2]).toBe(e.items[2]);
    expect(e.items[0].durationMin).toBe(60); // input not mutated
  });
});
