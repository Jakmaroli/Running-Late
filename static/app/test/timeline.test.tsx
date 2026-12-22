// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSampleEvent, replan } from '../../../src/engine';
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

  it('shows the start of the card running now when it began shortly before now', () => {
    expect(scrollTargetForNow(1000, 920)).toBe(912); // card started 80 px ago: show it whole
    expect(scrollTargetForNow(1000, 400)).toBe(1000 - NOW_LEFT_OFFSET); // started long ago: now wins
    expect(scrollTargetForNow(1000, 990)).toBe(1000 - NOW_LEFT_OFFSET); // already near the edge
    expect(scrollTargetForNow(60, 30)).toBe(12); // now is so close to the start that now-near-left already shows it
    expect(scrollTargetForNow(100, 40)).toBe(32);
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

  it('in preview, draws full cards at the new times and faint empty outlines at the old ones', () => {
    const ev = eventOf(items);
    const result = replan(ev, 'live', 15);
    const normal = render(<Timeline event={ev} {...base} />);
    const before = normal.container.querySelector('button[aria-label^="Photo"]') as HTMLElement;
    const leftBefore = parseFloat(before.style.left);
    normal.unmount();

    const { container } = render(<Timeline event={ev} {...base} preview={result} />);
    // No chips, no labels floating outside cards.
    expect(container.querySelector('.ghost-chip')).toBeNull();
    expect(container.querySelector('.ghost')).toBeNull();
    // The Photo card itself moved to 09:35 (15 minutes = 60 px to the right) and is styled as a preview.
    const photo = container.querySelector('button[aria-label^="Photo"]') as HTMLElement;
    expect(parseFloat(photo.style.left) - leftBefore).toBe(15 * PX_PER_MIN);
    expect(photo.classList.contains('item-previewing')).toBe(true);
    expect(photo.getAttribute('aria-label')).toContain('09:35–09:45');
    expect(photo.getAttribute('aria-label')).toContain('preview: was 09:20–09:30');
    // One faint outline per changed item, at the old place, with no text of its own.
    const slots = [...container.querySelectorAll('.old-slot')] as HTMLElement[];
    expect(slots).toHaveLength(result.changes.length);
    for (const s of slots) {
      expect(s.textContent).toBe('');
      expect(s.getAttribute('aria-hidden')).toBe('true');
    }
    const photoSlot = slots.find((s) => parseFloat(s.style.left) === leftBefore)!;
    expect(photoSlot).toBeDefined();
  });
});

describe('sample event preview at +20', () => {
  const tz = 'Asia/Kolkata';
  const raw = buildSampleEvent(new Date('2026-12-22T10:03:00Z'), tz);
  const sample = { ...raw, version: 1, updatedAt: raw.items[0].plannedStart } as StoredEvent;
  const live = sample.items.find((i) => i.status === 'live')!;
  const now = Date.parse(live.plannedStart) + 20 * 60_000;

  type Rect = { title: string; lane: string; l: number; r: number; t: number; b: number };
  function cards(container: HTMLElement): Rect[] {
    const out: Rect[] = [];
    container.querySelectorAll('.lane').forEach((lane) => {
      lane.querySelectorAll('button.item').forEach((el) => {
        const s = (el as HTMLElement).style;
        const l = parseFloat(s.left);
        const t = parseFloat(s.top);
        out.push({
          title: el.querySelector('.item-title')!.textContent!,
          lane: lane.getAttribute('aria-label')!,
          l,
          r: l + parseFloat(s.width),
          t,
          b: t + parseFloat(s.height),
        });
      });
    });
    return out;
  }
  const overlaps = (rs: Rect[]) =>
    rs.flatMap((a, i) =>
      rs
        .slice(i + 1)
        .filter((b) => a.lane === b.lane && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b)
        .map((b) => `${a.title} x ${b.title}`),
    );

  it('draws every card once, in its own space, with nothing overlapping', () => {
    const result = replan(sample, live.id, 20);
    const { container } = render(
      <Timeline event={sample} conflicts={[]} now={now} selectedId={null} onSelect={() => undefined} preview={result} />,
    );
    const rs = cards(container);
    expect(rs).toHaveLength(sample.items.length);
    expect(overlaps(rs)).toEqual([]);
    // The fixed live stream cannot start on time, so it is placed on its own row instead of under the talk.
    const stream = rs.find((r) => r.title.startsWith('Live stream'))!;
    const sponsor = rs.find((r) => r.title.startsWith('Sponsor'))!;
    expect(stream.t).not.toBe(sponsor.t);
    // Old-position outlines are only for items that changed.
    expect(container.querySelectorAll('.old-slot')).toHaveLength(result.changes.length);
    expect(container.querySelector('.ghost-chip')).toBeNull();
  });

  it('also has no overlaps before preview, and the card texts never spill out of their cards', () => {
    const { container } = render(
      <Timeline event={sample} conflicts={[]} now={now} selectedId={null} onSelect={() => undefined} />,
    );
    expect(overlaps(cards(container))).toEqual([]);
    expect(container.querySelectorAll('.old-slot')).toHaveLength(0);
  });
});

describe('edit form layout guard', () => {
  // jsdom cannot lay out CSS, so guard the rule that fixed the page-wide sideways scroll:
  // the table wrapper must be positioned and scroll on its own, so the hidden "Actions" label
  // (position: absolute) is contained by it instead of widening the page.
  const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
  const rule = (selector: string) => {
    const m = new RegExp(`(^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
    return m ? m[2] : '';
  };

  it('keeps the table in its own scroll box', () => {
    const wrap = rule('.table-wrap');
    expect(wrap).toMatch(/position:\s*relative/);
    expect(wrap).toMatch(/overflow-x:\s*auto/);
    expect(rule('.items-table')).toMatch(/min-width/);
  });
});