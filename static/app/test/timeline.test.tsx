// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { replan } from '../../../src/engine';
import type { StoredEvent, StoredItem } from '../../../src/shared/api';
import {
  badgeWidth,
  fitBadges,
  itemLayout,
  itemWidth,
  NOW_LEFT_OFFSET,
  PX_PER_MIN,
  READABLE_MIN,
  scrollTargetForNow,
  type Badge,
} from '../src/layout';
import { Timeline } from '../src/Timeline';

afterEach(cleanup);

describe('layout rules', () => {
  it('uses 240 px per hour (double the old 120)', () => {
    expect(PX_PER_MIN * 60).toBe(240);
    expect(itemWidth(60)).toBe(236);
  });

  it('gives every item of 20 minutes or more a readable, non-compact layout', () => {
    for (const min of [20, 25, 30, 45, 60, 120]) expect(itemLayout(min).compact).toBe(false);
    for (const min of [5, 10, 19]) {
      expect(itemLayout(min).compact).toBe(true);
      expect(itemLayout(min).time).toBe('none');
    }
    expect(READABLE_MIN).toBe(20);
  });

  it('shows the full range only when it fits, otherwise the start time', () => {
    expect(itemLayout(20).time).toBe('start');
    expect(itemLayout(30).time).toBe('range');
  });

  it('shows whole badges only, highest priority first', () => {
    const b = (label: string, kind: Badge['kind']): Badge => ({ key: label, label, kind });
    const all = [b('Live', 'live'), b('Fixed', 'fixed'), b('10 min late', 'warning')];
    const inner = itemLayout(20).inner; // 60 px
    const shown = fitBadges(all, inner);
    expect(shown.map((x) => x.label)).toEqual(['Live']); // "Fixed" would not fit whole, so it is not shown
    let used = 0;
    shown.forEach((s, i) => (used += badgeWidth(s.label) + (i ? 4 : 0)));
    expect(used).toBeLessThanOrEqual(inner);
    expect(fitBadges(all, 400).map((x) => x.label)).toEqual(['Live', 'Fixed', '10 min late']);
    expect(fitBadges(all, 10)).toEqual([]);
  });

  it('does not show a low-priority badge while a higher one is hidden', () => {
    const wide: Badge = { key: 'a', label: 'A very long badge label', kind: 'warning' };
    const small: Badge = { key: 'b', label: 'Hi', kind: 'live' };
    expect(fitBadges([wide, small], 80)).toEqual([]);
  });

  it('scrolls so "now" sits near the left edge, never negative', () => {
    expect(scrollTargetForNow(1000)).toBe(1000 - NOW_LEFT_OFFSET);
    expect(scrollTargetForNow(10)).toBe(0);
  });
});

const TZ = 'Asia/Kolkata';
const T = (hhmm: string) => `2026-12-22T${hhmm}:00+05:30`;
const iso = (s: string) => new Date(s).toISOString();

function item(p: Partial<StoredItem> & { id: string; title: string; start: string; dur: number }): StoredItem {
  return {
    id: p.id,
    title: p.title,
    plannedStart: iso(p.start),
    durationMin: p.dur,
    minDurationMin: p.minDurationMin ?? p.dur,
    ownerName: p.ownerName ?? 'Owner',
    location: p.location ?? 'Hall',
    dependsOn: p.dependsOn ?? [],
    fixedStart: p.fixedStart ?? false,
    status: p.status ?? 'upcoming',
    originalStart: iso(p.start),
    originalDurationMin: p.dur,
  };
}

function eventOf(items: StoredItem[]): StoredEvent {
  return { id: 'e1', name: 'Test', timezone: TZ, items, version: 1, updatedAt: iso(T('08:00')) };
}

describe('Timeline rendering', () => {
  const items = [
    item({ id: 'live', title: 'Opening keynote', start: T('09:00'), dur: 20, status: 'live', fixedStart: true }),
    item({ id: 'tiny', title: 'Photo', start: T('09:20'), dur: 10 }),
    item({ id: 'long', title: 'Team formation and mentoring', start: T('09:30'), dur: 45 }),
  ];
  const now = Date.parse(T('09:10'));
  const base = { conflicts: [], now, selectedId: null, onSelect: () => undefined };

  it('shows name, time and a whole badge for a 20-minute item', () => {
    const { container } = render(<Timeline event={eventOf(items)} {...base} />);
    const el = container.querySelector('button[aria-label^="Opening keynote"]')!;
    expect(el.querySelector('.item-title')!.textContent).toBe('Opening keynote');
    expect(el.querySelector('.item-time')!.textContent).toBe('09:00');
    const badges = [...el.querySelectorAll('.item-badges .lozenge')].map((n) => n.textContent);
    expect(badges).toEqual(['Live']); // "Fixed" does not fit whole, so it is left out rather than cut
    // The title comes first, then the time, then the badges (time and badge below the name).
    const order = [...el.children].map((c) => c.className.split(' ')[0]);
    expect(order.filter((c) => ['item-title', 'item-time', 'item-badges'].includes(c))).toEqual([
      'item-title',
      'item-time',
      'item-badges',
    ]);
  });

  it('shows the full range for a longer item and only the name for a very short one', () => {
    const { container } = render(<Timeline event={eventOf(items)} {...base} />);
    const long = container.querySelector('button[aria-label^="Team formation"]')!;
    expect(long.querySelector('.item-time')!.textContent).toBe('09:30–10:15');
    const tiny = container.querySelector('button[aria-label^="Photo"]')!;
    expect(tiny.classList.contains('item-compact')).toBe(true);
    expect(tiny.querySelector('.item-title')!.textContent).toBe('Photo');
    expect(tiny.querySelector('.item-badges')).toBeNull();
    expect(tiny.getAttribute('title')).toContain('09:20–09:30');
  });

  it('puts the now label in the axis, below the items, and draws the line under the items', () => {
    const { container } = render(<Timeline event={eventOf(items)} {...base} />);
    expect(container.querySelector('.axis .now-label')!.textContent).toBe('Now 09:10');
    expect(container.querySelectorAll('.lane .now-label')).toHaveLength(0);
    expect(container.querySelector('.now-line')).not.toBeNull();
    // The live item shows a small tick at the current time instead of a line through its text.
    expect(container.querySelector('button[aria-label^="Opening keynote"] .now-tick')).not.toBeNull();
    expect(container.querySelector('button[aria-label^="Photo"] .now-tick')).toBeNull();
  });

  it('in preview, a 10-minute item shows its new time in full', () => {
    const ev = eventOf(items);
    const result = replan(ev, 'live', 15);
    const { container } = render(<Timeline event={ev} {...base} preview={result} />);
    const chips = [...container.querySelectorAll('.ghost-chip')].map((n) => n.textContent);
    // Photo moves from 09:20–09:30 to 09:35–09:45.
    expect(chips.some((t) => t!.startsWith('Photo') && t!.includes('09:35–09:45'))).toBe(true);
    const tiny = container.querySelector('button[aria-label^="Photo"]')!;
    expect(tiny.getAttribute('aria-label')).toContain('would move to 09:35–09:45');
  });
});
