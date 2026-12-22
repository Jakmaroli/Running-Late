import { useEffect, useMemo, useRef } from 'react';
import { applyReplan } from '../../../src/engine';
import type { Conflict, ItemChange, ReplanResult } from '../../../src/engine';
import type { StoredEvent, StoredItem } from '../../../src/shared/api';
import { Badge, fitBadges, itemLayout, PX_PER_MIN, ROW_H, scrollTargetForNow } from './layout';
import { clock, day, endMs, localHour, localMinute, minutesText, range, toMs } from './time';

const MIN = 60_000;

interface Props {
  event: StoredEvent;
  conflicts: Conflict[];
  now: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** When set, show where items would move as dashed outlines. Nothing is saved. */
  preview?: ReplanResult | null;
  /** Briefly true after Apply/Undo so items slide to their new positions. */
  animate?: boolean;
}

interface Placed {
  item: StoredItem;
  start: number;
  end: number;
  row: number;
}

interface Lane {
  location: string;
  rows: number;
  items: Placed[];
}

function buildLanes(items: StoredItem[]): Lane[] {
  const byLoc = new Map<string, StoredItem[]>();
  for (const it of items) {
    const loc = it.location.trim() || 'No location';
    if (!byLoc.has(loc)) byLoc.set(loc, []);
    byLoc.get(loc)!.push(it);
  }
  return [...byLoc.entries()].map(([location, list]) => {
    // Greedy rows so items that overlap in time stack instead of covering each other.
    const rowEnds: number[] = [];
    const placed = list
      .map((item) => ({ item, start: toMs(item.plannedStart), end: endMs(item.plannedStart, item.durationMin) }))
      .sort((a, b) => a.start - b.start || a.end - b.end)
      .map((p) => {
        let row = rowEnds.findIndex((e) => e <= p.start);
        if (row === -1) {
          row = rowEnds.length;
          rowEnds.push(p.end);
        } else rowEnds[row] = p.end;
        return { ...p, row };
      });
    return { location, rows: Math.max(1, rowEnds.length), items: placed };
  });
}

function describe(item: StoredItem, timezone: string, conflict?: Conflict, change?: ItemChange): string {
  const start = toMs(item.plannedStart);
  const parts = [
    item.title,
    range(start, endMs(item.plannedStart, item.durationMin), timezone),
    item.status === 'live' ? 'live now' : item.status,
  ];
  if (item.fixedStart) parts.push('fixed time');
  if (item.ownerName) parts.push(`owner ${item.ownerName}`);
  const shift = Math.round((start - toMs(item.originalStart)) / MIN);
  if (shift > 0) parts.push(`${shift} min later than planned`);
  if (change) parts.push(`preview: was ${range(toMs(change.oldStart), toMs(change.oldEnd), timezone)}`);
  if (conflict) parts.push(`cannot start on time, ${conflict.missedMin} min late`);
  return parts.join(', ');
}

/** Badges for an item, highest priority first. */
function badgesFor(item: StoredItem, shift: number, conflict?: Conflict, change?: ItemChange): Badge[] {
  const out: Badge[] = [];
  const shortened = item.originalDurationMin - item.durationMin;
  if (conflict) out.push({ key: 'late', label: `${conflict.missedMin} min late`, kind: 'warning' });
  if (change) {
    const label = change.shiftMin > 0 ? `Moves +${minutesText(change.shiftMin)}` : 'Ends later';
    out.push({ key: 'preview', label, kind: 'preview' });
    if (change.absorbedMin > 0) out.push({ key: 'shrink', label: `−${change.absorbedMin} min`, kind: 'preview' });
  }
  if (item.status === 'live') out.push({ key: 'live', label: 'Live', kind: 'live' });
  if (item.status === 'done') out.push({ key: 'done', label: 'Done', kind: 'done' });
  if (item.fixedStart) out.push({ key: 'fixed', label: 'Fixed', kind: 'fixed' });
  if (!change) {
    if (!conflict && shift > 0) out.push({ key: 'moved', label: `+${minutesText(shift)}`, kind: 'moved' });
    if (shortened > 0) out.push({ key: 'short', label: `−${shortened} min`, kind: 'moved' });
  }
  return out;
}

/** Whether a room is in use now, and until when. Rescue relies on free rooms, so show them. */
function RoomState({ items, now, timezone }: { items: Placed[]; now: number; timezone: string }) {
  const open = items.filter((p) => p.item.status !== 'done');
  const using = open.filter((p) => p.start <= now && now < p.end);
  if (using.length > 0) {
    return <span className="room room-busy">In use until {clock(Math.max(...using.map((p) => p.end)), timezone)}</span>;
  }
  const next = open.filter((p) => p.start > now).sort((a, b) => a.start - b.start)[0];
  return <span className="room room-free">{next ? `Free until ${clock(next.start, timezone)}` : 'Free'}</span>;
}

function Lock() {
  return (
    <svg className="lock" viewBox="0 0 12 14" width="10" height="12" aria-hidden="true" focusable="false">
      <path d="M3 6V4a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="1" y="6" width="10" height="7" rx="1.5" fill="currentColor" />
    </svg>
  );
}

export function Timeline({ event, conflicts, now, selectedId, onSelect, preview, animate }: Props) {
  const tz = event.timezone;
  const scrollRef = useRef<HTMLDivElement>(null);
  // In preview, draw the day exactly as it will look after Apply: items at their new times.
  const shown = useMemo<StoredItem[]>(
    () => (preview ? (applyReplan(event, preview).items as StoredItem[]) : event.items),
    [event, preview],
  );
  // Rooms keep their place on screen while the page is open, even when an item changes room.
  const roomOrder = useRef<{ eventId: string; rooms: string[] }>({ eventId: '', rooms: [] });
  const lanes = useMemo(() => {
    const built = buildLanes(shown);
    if (roomOrder.current.eventId !== event.id) roomOrder.current = { eventId: event.id, rooms: [] };
    const known = roomOrder.current.rooms;
    for (const l of built) if (!known.includes(l.location)) known.push(l.location);
    return built.sort((a, b) => known.indexOf(a.location) - known.indexOf(b.location));
  }, [shown, event.id]);
  const shownConflicts = preview
    ? [...conflicts.filter((c) => !preview.conflicts.some((p) => p.itemId === c.itemId)), ...preview.conflicts]
    : conflicts;
  const conflictById = new Map(shownConflicts.map((c) => [c.itemId, c]));
  const changeById = new Map<string, ItemChange>((preview?.changes ?? []).map((c) => [c.itemId, c]));

  const { from, to } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const it of shown) {
      lo = Math.min(lo, toMs(it.plannedStart), toMs(it.originalStart));
      hi = Math.max(hi, endMs(it.plannedStart, it.durationMin), endMs(it.originalStart, it.originalDurationMin));
    }
    return { from: lo - 30 * MIN, to: hi + 30 * MIN };
  }, [shown]);

  const x = (ms: number) => ((ms - from) / MIN) * PX_PER_MIN;
  const width = x(to);

  // Hour ticks on local hour boundaries of the event timezone.
  const ticks = useMemo(() => {
    const out: { ms: number; label: string; dayLabel?: string }[] = [];
    let t = from + ((60 - localMinute(from, tz)) % 60) * MIN;
    t = Math.floor(t / MIN) * MIN;
    let first = true;
    for (; t <= to; t += 60 * MIN) {
      const isMidnight = localHour(t, tz) === 0;
      out.push({ ms: t, label: clock(t, tz), dayLabel: first || isMidnight ? day(t, tz) : undefined });
      first = false;
    }
    return out;
  }, [from, to, tz]);

  const nowVisible = now >= from && now <= to;

  // On first show, scroll so "now" sits near the left edge (or the first item, if now is outside the event).
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || scrolledFor.current === event.id) return;
    scrolledFor.current = event.id;
    const anchor = nowVisible ? x(now) : x(toMs(event.items[0]?.plannedStart ?? new Date(from).toISOString()));
    // The card running now: reveal its start too, unless it began long ago.
    const running = event.items.filter((i) => toMs(i.plannedStart) <= now && now < endMs(i.plannedStart, i.durationMin));
    const runningLeft = nowVisible && running.length > 0 ? x(Math.min(...running.map((i) => toMs(i.plannedStart)))) : undefined;
    el.scrollLeft = scrollTargetForNow(anchor, runningLeft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id]);

  return (
    <section className={`timeline${animate ? ' timeline-animate' : ''}`} aria-label="Run of show by location">
      <div className="timeline-labels" aria-hidden="true">
        <div className="axis-spacer" />
        {lanes.map((lane) => (
          <div key={lane.location} className="lane-label" style={{ height: lane.rows * ROW_H }}>
            <span className="lane-name">{lane.location}</span>
            <RoomState items={lane.items} now={now} timezone={tz} />
          </div>
        ))}
      </div>

      <div className="timeline-scroll" ref={scrollRef} tabIndex={0} aria-label="Timeline, scroll sideways">
        <div className="timeline-canvas" style={{ width }}>
          <div className="axis">
            {ticks.map((t) => (
              <div key={t.ms} className="tick" style={{ left: x(t.ms) }}>
                <span className="tick-time">
                  {t.dayLabel && <span className="tick-day">{t.dayLabel} </span>}
                  {t.label}
                </span>
              </div>
            ))}
            {/* The label lives in the axis so it never covers an item. */}
            {nowVisible && (
              <span className="now-label" style={{ left: x(now) }}>
                Now {clock(now, tz)}
              </span>
            )}
          </div>

          {lanes.map((lane) => (
            <div
              key={lane.location}
              role="group"
              aria-label={lane.location}
              className="lane"
              style={{ height: lane.rows * ROW_H }}
            >
              {ticks.map((t) => (
                <div key={t.ms} className="gridline" style={{ left: x(t.ms) }} aria-hidden="true" />
              ))}

              {/* Old positions: faint empty outlines behind the cards, no text. */}
              {lane.items.map(({ item, row }) => {
                const ch = changeById.get(item.id);
                if (!ch) return null;
                const os = toMs(ch.oldStart);
                const oe = toMs(ch.oldEnd);
                return (
                  <div
                    key={`old-${item.id}`}
                    className="old-slot"
                    aria-hidden="true"
                    // Taller than a card (4 px above and below) so it stays visible even when a new card covers it sideways.
                    style={{ left: x(os) + 2, width: itemLayout((oe - os) / MIN).width, top: row * ROW_H + 2, height: ROW_H - 4 }}
                  />
                );
              })}

              {lane.items.map(({ item, start, end, row }) => {
                const conflict = conflictById.get(item.id);
                const change = changeById.get(item.id);
                const shift = Math.round((start - toMs(item.originalStart)) / MIN);
                const layout = itemLayout((end - start) / MIN);
                const badges = layout.compact ? [] : fitBadges(badgesFor(item, shift, conflict, change), layout.inner);
                const left = x(start) + 2;
                const containsNow = nowVisible && now >= start && now < end;
                const classes = [
                  'item',
                  `item-${item.status}`,
                  layout.compact ? 'item-compact' : '',
                  item.fixedStart ? 'item-fixed' : '',
                  !item.fixedStart && item.status === 'upcoming' && item.minDurationMin < item.durationMin ? 'item-flex' : '',
                  conflict ? 'item-conflict' : '',
                  change ? 'item-previewing' : '',
                  selectedId === item.id ? 'item-selected' : '',
                ].join(' ');
                const label = describe(item, tz, conflict, change);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={classes}
                    style={{ left, width: layout.width, top: row * ROW_H + 6, height: ROW_H - 12 }}
                    aria-pressed={selectedId === item.id}
                    aria-label={label}
                    title={label}
                    onClick={() => onSelect(item.id)}
                  >
                    {containsNow && <span className="now-tick" style={{ left: x(now) - left }} aria-hidden="true" />}
                    {item.status === 'live' && containsNow && (
                      <span className="item-progress" style={{ width: `${((now - start) / (end - start)) * 100}%` }} aria-hidden="true" />
                    )}
                    <span className="item-title">
                      {item.fixedStart && !layout.compact && <Lock />}
                      {item.title}
                    </span>
                    {layout.time !== 'none' && (
                      <span className="item-time">{layout.time === 'range' ? range(start, end, tz) : clock(start, tz)}</span>
                    )}
                    {badges.length > 0 && (
                      <span className="item-badges">
                        {badges.map((b) => (
                          <span key={b.key} className={`lozenge lozenge-${b.kind}`}>
                            {b.label}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}

          {/* Behind the items, below the axis: it can never cover item text. */}
          {nowVisible && <div className="now-line" style={{ left: x(now) }} aria-hidden="true" />}
        </div>
      </div>
    </section>
  );
}
