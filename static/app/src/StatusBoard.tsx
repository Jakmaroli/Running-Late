// The board at the top of an event: how the day stands, what is on now, what is next,
// and the next time that can't move. Read-only, worked out from the saved event.

import type { Conflict } from '../../../src/engine';
import type { StoredEvent } from '../../../src/shared/api';
import { clock, endMs, minutesText, toMs } from './time';

const MIN = 60_000;

interface Props {
  event: StoredEvent;
  conflicts: Conflict[];
  now: number;
  behindPlanMin: number;
  busy: boolean;
  /** Open the live item so its delay can be entered. */
  onReportLate: (itemId: string) => void;
}

export function StatusBoard({ event, conflicts, now, behindPlanMin, busy, onReportLate }: Props) {
  const tz = event.timezone;
  const byStart = [...event.items].sort((a, b) => toMs(a.plannedStart) - toMs(b.plannedStart));
  const live = byStart.filter((i) => i.status === 'live');
  const current = live[0];
  const upcoming = byStart.filter((i) => i.status === 'upcoming');
  const next = upcoming[0];
  const fixed = upcoming.find((i) => i.fixedStart);
  const fixedConflict = fixed && conflicts.find((c) => c.itemId === fixed.id);
  const late = behindPlanMin > 0;

  let endsIn = '';
  if (current) {
    const left = Math.ceil((endMs(current.plannedStart, current.durationMin) - now) / MIN);
    endsIn = left > 0 ? `${minutesText(left)} left` : left === 0 ? 'ending now' : `${minutesText(-left)} over`;
  }

  return (
    <section className={`board${late ? ' board-late' : ''}`} aria-label="Event status">
      <div className="board-cell board-status">
        <span className="board-label">Status</span>
        <span className="board-big" role="status">
          {late ? `${minutesText(behindPlanMin)} behind plan` : 'On plan'}
        </span>
      </div>

      <div className="board-cell board-now">
        <span className="board-label">
          On now{live.length > 1 ? `, and ${live.length - 1} more` : ''}
        </span>
        {current ? (
          <>
            <span className="board-title">{current.title}</span>
            <span className="board-meta">
              Ends {clock(endMs(current.plannedStart, current.durationMin), tz)} · {endsIn}
            </span>
          </>
        ) : (
          <span className="board-meta">Nothing is marked live</span>
        )}
      </div>
      {current && (
        <button type="button" className="board-btn" disabled={busy} onClick={() => onReportLate(current.id)}>
          Running late?
        </button>
      )}

      <div className="board-cell">
        <span className="board-label">Up next</span>
        {next ? (
          <>
            <span className="board-title">{next.title}</span>
            <span className="board-meta">
              {clock(toMs(next.plannedStart), tz)} · {next.location}
            </span>
          </>
        ) : (
          <span className="board-meta">Nothing left</span>
        )}
      </div>

      <div className={`board-cell${fixedConflict ? ' board-risk' : ''}`}>
        <span className="board-label">Next fixed time</span>
        {fixed ? (
          <>
            <span className="board-title">{fixed.title}</span>
            <span className="board-meta">
              {clock(toMs(fixed.plannedStart), tz)} · {fixedConflict ? `misses by ${fixedConflict.missedMin} min` : 'on time'}
            </span>
          </>
        ) : (
          <span className="board-meta">None left</span>
        )}
      </div>
    </section>
  );
}
