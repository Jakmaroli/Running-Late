import { useEffect, useMemo, useRef } from 'react';
import type { Conflict, ItemChange, ReplanResult } from '../../../src/engine';
import type { StoredEvent, StoredItem } from '../../../src/shared/api';
import { clock, day, endMs, localHour, localMinute, minutesText, range, toMs } from './time';

const PX_PER_MIN = 2;
const ROW_H = 68;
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

function describe(item: StoredItem, timezone: string, conflict?: Conflict): string {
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
  if (conflict) parts.push(`cannot start on time, ${conflict.missedMin} min late`);
  return parts.join(', ');
}

export function Timeline({ event, conflicts, now, selectedId, onSelect, preview, animate }: Props) {
  const tz = event.timezone;
  const scrollRef = useRef<HTMLDivElement>(null);
  const lanes = useMemo(() => buildLanes(event.items), [event.items]);
  const shownConflicts = preview ? [...conflicts.filter((c) => !preview.conflicts.some((p) => p.itemId === c.itemId)), ...preview.conflicts] : conflicts;
  const conflictById = new Map(shownConflicts.map((c) => [c.itemId, c]));
  const changeById = new Map<string, ItemChange>((preview?.changes ?? []).map((c) => [c.itemId, c]));

  const { from, to } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const it of event.items) {
      lo = Math.min(lo, toMs(it.plannedStart), toMs(it.originalStart));
      hi = Math.max(hi, endMs(it.plannedStart, it.durationMin), endMs(it.originalStart, it.originalDurationMin));
    }
    for (const s of preview?.schedule ?? []) hi = Math.max(hi, toMs(s.end));
    return { from: lo - 30 * MIN, to: hi + 30 * MIN };
  }, [event.items, preview]);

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

  // Bring "now" into view once when the event first appears.
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || scrolledFor.current === event.id) return;
    scrolledFor.current = event.id;
    const target = nowVisible ? x(now) : x(toMs(event.items[0]?.plannedStart ?? new Date(from).toISOString()));
    el.scrollLeft = Math.max(0, target - el.clientWidth / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id]);

  return (
    <section className={`timeline${animate ? ' timeline-animate' : ''}`} aria-label="Run of show by location">
      <div className="timeline-labels" aria-hidden="true">
        <div className="axis-spacer" />
        {lanes.map((lane) => (
          <div key={lane.location} className="lane-label" style={{ height: lane.rows * ROW_H }}>
            {lane.location}
          </div>
        ))}
      </div>

      <div className="timeline-scroll" ref={scrollRef} tabIndex={0} aria-label="Timeline, scroll sideways">
        <div className="timeline-canvas" style={{ width }}>
          <div className="axis">
            {ticks.map((t) => (
              <div key={t.ms} className="tick" style={{ left: x(t.ms) }}>
                {t.dayLabel && <span className="tick-day">{t.dayLabel}</span>}
                <span className="tick-time">{t.label}</span>
              </div>
            ))}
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
              {/* Preview outlines sit behind the real items, at the new times. */}
              {lane.items.map(({ item, row }) => {
                const ch = changeById.get(item.id);
                if (!ch) return null;
                const ns = toMs(ch.newStart);
                const ne = toMs(ch.newEnd);
                return (
                  <div
                    key={`ghost-${item.id}`}
                    className="ghost"
                    aria-hidden="true"
                    style={{
                      left: x(ns) + 2,
                      width: Math.max(28, ((ne - ns) / MIN) * PX_PER_MIN - 4),
                      top: row * ROW_H + 6,
                      height: ROW_H - 12,
                    }}
                  >
                    <span className="ghost-label">New {range(ns, ne, tz)}</span>
                  </div>
                );
              })}
              {lane.items.map(({ item, start, end, row }) => {
                const conflict = conflictById.get(item.id);
                const change = changeById.get(item.id);
                const shift = Math.round((start - toMs(item.originalStart)) / MIN);
                const shortened = item.originalDurationMin - item.durationMin;
                const classes = [
                  'item',
                  `item-${item.status}`,
                  item.fixedStart ? 'item-fixed' : '',
                  conflict ? 'item-conflict' : '',
                  change ? 'item-previewing' : '',
                  selectedId === item.id ? 'item-selected' : '',
                ].join(' ');
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={classes}
                    style={{
                      left: x(start) + 2,
                      width: Math.max(28, ((end - start) / MIN) * PX_PER_MIN - 4),
                      top: row * ROW_H + 6,
                      height: ROW_H - 12,
                    }}
                    aria-pressed={selectedId === item.id}
                    aria-label={describe(item, tz, conflict)}
                    title={describe(item, tz, conflict)}
                    onClick={() => onSelect(item.id)}
                  >
                    <span className="item-title">{item.title}</span>
                    <span className="item-meta">
                      {item.status === 'live' && <span className="lozenge lozenge-live">Live</span>}
                      {item.status === 'done' && <span className="lozenge lozenge-done">Done</span>}
                      {item.fixedStart && <span className="lozenge lozenge-fixed">Fixed</span>}
                      {conflict && <span className="lozenge lozenge-warning">{conflict.missedMin} min late</span>}
                      {change ? (
                        <span className="lozenge lozenge-preview">
                          {change.shiftMin > 0 ? `Moves +${minutesText(change.shiftMin)}` : 'Ends later'}
                          {change.absorbedMin > 0 ? `, −${change.absorbedMin} min` : ''}
                        </span>
                      ) : (
                        <>
                          {!conflict && shift > 0 && <span className="lozenge lozenge-moved">+{minutesText(shift)}</span>}
                          {shortened > 0 && <span className="lozenge lozenge-moved">−{shortened} min</span>}
                        </>
                      )}
                      <span className="item-time">{range(start, end, tz)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}

          {nowVisible && (
            <div className="now-line" style={{ left: x(now) }} aria-hidden="true">
              <span className="now-label">Now {clock(now, tz)}</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
