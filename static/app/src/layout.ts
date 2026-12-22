// Pure layout rules for the timeline, kept out of the component so they can be tested
// (jsdom has no real layout, so widths are computed, not measured).

/** 4 px per minute: 240 px per hour. */
export const PX_PER_MIN = 4;
/** Height of one lane row. Items are ROW_H - 12 tall. */
export const ROW_H = 96;
/** Items at least this long must show a readable name. */
export const READABLE_MIN = 20;
/** Keep "now" this far from the left edge of the scroll area when the page loads. */
export const NOW_LEFT_OFFSET = 48;

const ITEM_PAD_X = 6;
const ITEM_BORDER_X = 4; // allow for the thicker live/conflict borders
const MIN_ITEM_WIDTH = 24;
const BADGE_GAP = 4;
/** Conservative width of "09:00–10:00" at 11px with tabular numbers. */
const RANGE_TEXT_WIDTH = 68;

export type BadgeKind = 'warning' | 'preview' | 'live' | 'done' | 'fixed' | 'moved';

export interface Badge {
  key: string;
  label: string;
  kind: BadgeKind;
}

export function itemWidth(durationMin: number): number {
  return Math.max(MIN_ITEM_WIDTH, durationMin * PX_PER_MIN - 4);
}

export interface ItemLayout {
  width: number;
  /** Under 20 min: one-line name only; details are in the tooltip and the detail panel. */
  compact: boolean;
  /** 'range' = 09:00–10:00, 'start' = 09:00 (not enough room for the range), 'none' = compact. */
  time: 'range' | 'start' | 'none';
  /** Space inside the item for text. */
  inner: number;
}

export function itemLayout(durationMin: number): ItemLayout {
  const width = itemWidth(durationMin);
  const inner = width - 2 * ITEM_PAD_X - ITEM_BORDER_X;
  if (durationMin < READABLE_MIN) return { width, compact: true, time: 'none', inner };
  return { width, compact: false, time: inner >= RANGE_TEXT_WIDTH ? 'range' : 'start', inner };
}

/** Estimated width of a lozenge: 11px bold text plus padding. Deliberately generous. */
export function badgeWidth(label: string): number {
  return Math.ceil(label.length * 7.6) + 10;
}

/**
 * Keep badges, highest priority first, only while whole badges fit on one line.
 * Stops at the first that doesn't fit, so a low-priority badge never shows while a
 * higher one is hidden. A badge is shown whole or not at all.
 */
export function fitBadges(badges: Badge[], inner: number): Badge[] {
  const shown: Badge[] = [];
  let used = 0;
  for (const b of badges) {
    const w = badgeWidth(b.label) + (shown.length > 0 ? BADGE_GAP : 0);
    if (used + w > inner) break;
    shown.push(b);
    used += w;
  }
  return shown;
}

/** If the card running now started within this many px before "now", scroll to show its start too. */
export const REVEAL_CARD_MAX = 480;

/**
 * Where to scroll on first show: "now" near the left edge. If the card running now started
 * only a little earlier, scroll to its start instead (so its name and badges aren't cut off),
 * which still keeps "now" close to the left edge.
 */
export function scrollTargetForNow(nowX: number, runningCardLeft?: number): number {
  const byNow = nowX - NOW_LEFT_OFFSET;
  if (runningCardLeft !== undefined && nowX - runningCardLeft <= REVEAL_CARD_MAX && runningCardLeft - 8 < byNow) {
    return Math.max(0, runningCardLeft - 8);
  }
  return Math.max(0, byNow);
}