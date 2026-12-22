import type { Conflict, ItemStatus } from '../../../src/engine';
import type { StoredEvent, StoredItem } from '../../../src/shared/api';
import { endMs, range, toMs } from './time';

interface Props {
  event: StoredEvent;
  item: StoredItem;
  conflict?: Conflict;
  saving: ItemStatus | null;
  onSetStatus: (status: ItemStatus) => void;
  onClose: () => void;
}

const STATUS_LABEL: Record<ItemStatus, string> = { upcoming: 'Upcoming', live: 'Live', done: 'Done' };

export function ItemDetail({ event, item, conflict, saving, onSetStatus, onClose }: Props) {
  const tz = event.timezone;
  const now = range(toMs(item.plannedStart), endMs(item.plannedStart, item.durationMin), tz);
  const planned = range(toMs(item.originalStart), endMs(item.originalStart, item.originalDurationMin), tz);
  const changed = now !== planned;
  const deps = item.dependsOn
    .map((id) => event.items.find((i) => i.id === id)?.title)
    .filter((t): t is string => Boolean(t));

  const actions: { status: ItemStatus; label: string }[] = [];
  if (item.status !== 'live') actions.push({ status: 'live', label: 'Mark live' });
  if (item.status !== 'done') actions.push({ status: 'done', label: 'Mark done' });

  return (
    <section className="detail" aria-labelledby="detail-title">
      <div className="detail-head">
        <div>
          <h2 id="detail-title" className="detail-title">{item.title}</h2>
          <div className="detail-tags">
            <span className={`lozenge lozenge-${item.status}`}>{STATUS_LABEL[item.status]}</span>
            {item.fixedStart && <span className="lozenge lozenge-fixed">Fixed time</span>}
          </div>
        </div>
        <button type="button" className="btn btn-subtle" onClick={onClose}>
          Close
        </button>
      </div>

      {conflict && (
        <p className="inline-warning">
          Can’t start on time: {conflict.reason}. It would start {conflict.missedMin} min late. Later times assume it
          starts on time.
        </p>
      )}

      <dl className="detail-grid">
        <dt>Time</dt>
        <dd>
          {now}
          {changed && <span className="subtle"> (planned {planned})</span>}
        </dd>
        <dt>Location</dt>
        <dd>{item.location || 'No location'}</dd>
        <dt>Owner</dt>
        <dd>{item.ownerName || 'No owner'}</dd>
        <dt>Depends on</dt>
        <dd>{deps.length ? deps.join(', ') : 'Nothing'}</dd>
        {item.minDurationMin < item.durationMin && (
          <>
            <dt>Can shorten to</dt>
            <dd>{item.minDurationMin} min</dd>
          </>
        )}
      </dl>

      <div className="detail-actions">
        {actions.map((a, i) => (
          <button
            key={a.status}
            type="button"
            className={`btn ${i === 0 ? 'btn-primary' : 'btn-default'}`}
            disabled={saving !== null}
            aria-busy={saving === a.status}
            onClick={() => onSetStatus(a.status)}
          >
            {saving === a.status ? 'Saving…' : a.label}
          </button>
        ))}
      </div>
    </section>
  );
}
