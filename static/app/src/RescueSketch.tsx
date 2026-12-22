// A small before-and-after picture of one fix: the two items involved, in their rooms.
// Decorative: the card's text says the same thing.

import { applyRescueOption } from '../../../src/engine';
import type { Conflict, RescueOption, RunEvent } from '../../../src/engine';
import { endMs, toMs } from './time';

const LABEL_W = 78;
const W = 330;
const ROW = 30;

export function RescueSketch({ event, conflict, option }: { event: RunEvent; conflict: Conflict; option: RescueOption }) {
  const after = applyRescueOption(event, option);
  const pick = (e: RunEvent, id: string) => {
    const i = e.items.find((x) => x.id === id)!;
    return { room: i.location.trim(), start: toMs(i.plannedStart), end: endMs(i.plannedStart, i.durationMin) };
  };
  const old = pick(event, option.itemId);
  const cause = pick(after, conflict.causeItemId);
  const fixed = pick(after, conflict.itemId);
  const rooms = [...new Set([old.room, fixed.room, cause.room])];
  const all = [old, cause, fixed];
  const lo = Math.min(...all.map((a) => a.start));
  const hi = Math.max(...all.map((a) => a.end));
  const x = (ms: number) => LABEL_W + ((ms - lo) / (hi - lo)) * (W - LABEL_W - 2);
  const y = (room: string) => rooms.indexOf(room) * ROW + 4;
  const bar = (b: { room: string; start: number; end: number }, cls: string) => (
    <rect className={cls} x={x(b.start) + 1} y={y(b.room)} width={Math.max(4, x(b.end) - x(b.start) - 2)} height={ROW - 8} rx="4" />
  );
  return (
    <svg className="sketch" viewBox={`0 0 ${W} ${rooms.length * ROW}`} aria-hidden="true" focusable="false">
      {rooms.map((r) => (
        <g key={r}>
          <rect className="sk-lane" x={LABEL_W} y={y(r)} width={W - LABEL_W} height={ROW - 8} rx="4" />
          <text className="sk-room" x="0" y={y(r) + 15}>
            {r.length > 12 ? `${r.slice(0, 11)}…` : r}
          </text>
        </g>
      ))}
      {bar(fixed, 'sk-fixed')}
      {bar(cause, 'sk-moved')}
      {bar(old, 'sk-old')}
    </svg>
  );
}
