import { useState } from 'react';
import type { Conflict, ItemStatus } from '../../../src/engine';
import type { StoredEvent, StoredItem } from '../../../src/shared/api';
import { endMs, range, toMs } from './time';

const QUICK_DELAYS = [5, 10, 20];
const MAX_DELAY = 720;

interface Props {
  event: StoredEvent;
  item: StoredItem;
  conflict?: Conflict;
  saving: ItemStatus | null;
  /** Delay currently being previewed for this item, if any. */
  previewDelay: number | null;
  previewError: string | null;
  onSetStatus: (status: ItemStatus, alsoDoneItemId?: string) => void;
  onPreview: (delayMin: number) => void;
  onClose: () => void;
}

const STATUS_LABEL: Record<ItemStatus, string> = { upcoming: 'Upcoming', live: 'Live', done: 'Done' };
const sameRoom = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function ItemDetail(props: Props) {
  const { event, item, conflict, saving, previewDelay, previewError, onSetStatus, onPreview, onClose } = props;
  const tz = event.timezone;
  const [custom, setCustom] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const [askLive, setAskLive] = useState<StoredItem | null>(null);

  const now = range(toMs(item.plannedStart), endMs(item.plannedStart, item.durationMin), tz);
  const planned = range(toMs(item.originalStart), endMs(item.originalStart, item.originalDurationMin), tz);
  const changed = now !== planned;
  const deps = item.dependsOn
    .map((id) => event.items.find((i) => i.id === id)?.title)
    .filter((t): t is string => Boolean(t));

  const markLive = () => {
    // Another item still live in this room? Ask whether the earlier one has finished.
    const others = event.items
      .filter((i) => i.id !== item.id && i.status === 'live' && sameRoom(i.location, item.location))
      .sort((a, b) => toMs(a.plannedStart) - toMs(b.plannedStart));
    if (others.length > 0) setAskLive(others[0]);
    else onSetStatus('live');
  };

  const submitCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(custom);
    if (!/^\d+$/.test(custom.trim()) || n < 1 || n > MAX_DELAY) {
      setCustomError(`Enter whole minutes from 1 to ${MAX_DELAY}.`);
      return;
    }
    setCustomError(null);
    onPreview(n);
  };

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

      {item.status !== 'done' && (
        <div className="late-controls" role="group" aria-labelledby="late-label">
          <p id="late-label" className="late-label">
            {item.status === 'live' || item.fixedStart ? 'Running over by' : 'Starting late by'}
          </p>
          <div className="late-row">
            {QUICK_DELAYS.map((d) => (
              <button
                key={d}
                type="button"
                className={`btn btn-default ${previewDelay === d ? 'btn-selected' : ''}`}
                aria-pressed={previewDelay === d}
                onClick={() => onPreview(d)}
              >
                +{d} min
              </button>
            ))}
            <form className="custom-delay" onSubmit={submitCustom} noValidate>
              <label htmlFor="custom-delay">Custom</label>
              <input
                id="custom-delay"
                inputMode="numeric"
                value={custom}
                onChange={(e) => {
                  setCustom(e.target.value);
                  if (customError) setCustomError(null);
                }}
                aria-invalid={customError ? true : undefined}
                aria-describedby={customError ? 'custom-delay-error' : undefined}
                placeholder="e.g. 15"
              />
              <span className="subtle">min</span>
              <button type="submit" className="btn btn-default">
                Preview
              </button>
            </form>
          </div>
          {customError && (
            <p id="custom-delay-error" className="field-error">
              {customError}
            </p>
          )}
          {previewError && (
            <p className="field-error" role="alert">
              {previewError}
            </p>
          )}
        </div>
      )}

      {askLive ? (
        <div className="ask" role="group" aria-labelledby="ask-live">
          <p id="ask-live">
            <strong>{askLive.title}</strong> is still live in {askLive.location || 'this location'}. Mark it done?
          </p>
          <div className="detail-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving !== null}
              onClick={() => {
                onSetStatus('live', askLive.id);
                setAskLive(null);
              }}
            >
              Mark it done
            </button>
            <button
              type="button"
              className="btn btn-default"
              disabled={saving !== null}
              onClick={() => {
                onSetStatus('live');
                setAskLive(null);
              }}
            >
              Keep both live
            </button>
            <button type="button" className="btn btn-subtle" onClick={() => setAskLive(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="detail-actions">
          {item.status !== 'live' && (
            <button
              type="button"
              className="btn btn-default"
              disabled={saving !== null}
              aria-busy={saving === 'live'}
              onClick={markLive}
            >
              {saving === 'live' ? 'Saving…' : 'Mark live'}
            </button>
          )}
          {item.status !== 'done' && (
            <button
              type="button"
              className="btn btn-default"
              disabled={saving !== null}
              aria-busy={saving === 'done'}
              onClick={() => onSetStatus('done')}
            >
              {saving === 'done' ? 'Saving…' : 'Mark done'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
