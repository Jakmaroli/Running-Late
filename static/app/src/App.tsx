import { useCallback, useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import type { ItemStatus } from '../../../src/engine';
import type { EventState } from '../../../src/shared/api';
import { api, ApiError } from './api';
import { EmptyState } from './EmptyState';
import { ItemDetail } from './ItemDetail';
import { Timeline } from './Timeline';
import { clock, day, endMs, minutesText, toMs, viewerTimezone } from './time';

type Load = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'ready'; state: EventState };

interface Notice {
  tone: 'error' | 'warning';
  message: string;
  /** Offer a reload when the stored event has moved on under us. */
  reload: boolean;
}

const SAMPLE_ID = 'sample-hackathon';
const RELOAD_CODES = new Set(['VERSION_CONFLICT', 'NOT_FOUND']);

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export default function App() {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [timezone, setTimezone] = useState(viewerTimezone());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState<ItemStatus | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const now = useNow();

  const refresh = useCallback(async () => {
    setNotice(null);
    try {
      const state = await api.getState();
      setLoad({ kind: 'ready', state });
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Could not load the event.';
      // Keep showing the event if we already had one; the notice explains the failed refresh.
      setLoad((prev) => (prev.kind === 'ready' ? prev : { kind: 'failed', message }));
      setNotice({ tone: 'error', message, reload: true });
    }
  }, []);

  useEffect(() => {
    void refresh();
    // Use the Jira user's timezone for a newly loaded sample when available.
    view
      .getContext()
      .then((ctx) => {
        const tz = (ctx as { timezone?: string }).timezone;
        if (tz) setTimezone(tz);
      })
      .catch(() => undefined);
  }, [refresh]);

  const showError = (err: unknown) => {
    if (err instanceof ApiError) {
      setNotice({ tone: err.code === 'BUSY' ? 'warning' : 'error', message: err.message, reload: RELOAD_CODES.has(err.code) });
    } else {
      setNotice({ tone: 'error', message: 'Something went wrong. Try again.', reload: false });
    }
  };

  const loadSample = async () => {
    setLoadingSample(true);
    setNotice(null);
    try {
      const state = await api.loadSample(timezone);
      setLoad({ kind: 'ready', state });
      setSelectedId(null);
      setConfirmReset(false);
      setAnnouncement('Sample event loaded.');
    } catch (err) {
      showError(err);
    } finally {
      setLoadingSample(false);
    }
  };

  if (load.kind === 'loading') return <Skeleton />;

  if (load.kind === 'failed') {
    return (
      <main className="page">
        <div className="banner banner-error" role="alert">
          <p>{load.message}</p>
          <button type="button" className="btn btn-default" onClick={() => { setLoad({ kind: 'loading' }); void refresh(); }}>
            Try again
          </button>
        </div>
      </main>
    );
  }

  const { event, conflicts, behindPlanMin } = load.state;

  if (!event) {
    return (
      <main className="page">
        {notice && <NoticeBanner notice={notice} onReload={refresh} onDismiss={() => setNotice(null)} />}
        <EmptyState loading={loadingSample} onLoadSample={loadSample} />
      </main>
    );
  }

  const selected = event.items.find((i) => i.id === selectedId) ?? null;
  const starts = event.items.map((i) => toMs(i.plannedStart));
  const ends = event.items.map((i) => endMs(i.plannedStart, i.durationMin));
  const firstDay = day(Math.min(...starts), event.timezone);
  const lastDay = day(Math.max(...ends), event.timezone);

  const setStatus = async (status: ItemStatus) => {
    if (!selected) return;
    setSaving(status);
    setNotice(null);
    try {
      const state = await api.setStatus(event.id, selected.id, status, event.version);
      setLoad({ kind: 'ready', state });
      setAnnouncement(`${selected.title} marked ${status}.`);
    } catch (err) {
      showError(err);
    } finally {
      setSaving(null);
    }
  };

  return (
    <main className="page">
      <header className="event-head">
        <div>
          <div className="event-name-row">
            <h2 className="event-name">{event.name}</h2>
            {event.id === SAMPLE_ID && <span className="lozenge lozenge-neutral">Sample</span>}
          </div>
          <p className="subtle">
            {firstDay === lastDay ? firstDay : `${firstDay} – ${lastDay}`} · Times in {event.timezone}
          </p>
        </div>
        <div className="event-summary">
          <div className={`behind ${behindPlanMin > 0 ? 'behind-late' : ''}`}>
            <span className="behind-label">Behind plan</span>
            <span className="behind-value">{behindPlanMin > 0 ? minutesText(behindPlanMin) : 'On plan'}</span>
          </div>
          {event.id === SAMPLE_ID && !confirmReset && (
            <button type="button" className="btn btn-subtle" onClick={() => setConfirmReset(true)}>
              Reset sample
            </button>
          )}
        </div>
      </header>

      {confirmReset && (
        <div className="banner banner-warning" role="alertdialog" aria-labelledby="reset-q">
          <p id="reset-q">Reset the sample to a fresh copy? All changes to it will be lost.</p>
          <div className="banner-actions">
            <button type="button" className="btn btn-warning" onClick={loadSample} disabled={loadingSample}>
              {loadingSample ? 'Resetting…' : 'Reset sample'}
            </button>
            <button type="button" className="btn btn-subtle" onClick={() => setConfirmReset(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {notice && <NoticeBanner notice={notice} onReload={refresh} onDismiss={() => setNotice(null)} />}

      {conflicts.length > 0 && (
        <div className="banner banner-warning" role="status">
          <div>
            <p className="banner-title">
              {conflicts.length === 1 ? 'A fixed item can’t start on time' : `${conflicts.length} fixed items can’t start on time`}
            </p>
            <ul className="banner-list">
              {conflicts.map((c) => (
                <li key={c.itemId}>
                  <strong>{c.title}</strong> ({clock(toMs(c.fixedStart), event.timezone)}) would start {c.missedMin} min
                  late: {c.reason}.
                </li>
              ))}
            </ul>
            <p>Later times assume {conflicts.length === 1 ? 'it starts' : 'they start'} on time.</p>
          </div>
        </div>
      )}

      <Timeline
        event={event}
        conflicts={conflicts}
        now={now}
        selectedId={selectedId}
        onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
      />

      {selected ? (
        <ItemDetail
          event={event}
          item={selected}
          conflict={conflicts.find((c) => c.itemId === selected.id)}
          saving={saving}
          onSetStatus={setStatus}
          onClose={() => setSelectedId(null)}
        />
      ) : (
        <p className="hint subtle">Select an item to see its details or mark it live or done.</p>
      )}

      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </main>
  );
}

function NoticeBanner({ notice, onReload, onDismiss }: { notice: Notice; onReload: () => void; onDismiss: () => void }) {
  return (
    <div className={`banner banner-${notice.tone}`} role="alert">
      <p>{notice.message}</p>
      <div className="banner-actions">
        {notice.reload && (
          <button type="button" className="btn btn-default" onClick={onReload}>
            Reload
          </button>
        )}
        <button type="button" className="btn btn-subtle" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

function Skeleton() {
  return (
    <main className="page" aria-busy="true" aria-label="Loading event">
      <div className="skeleton skeleton-head" />
      <div className="skeleton-lanes">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton skeleton-lane" />
        ))}
      </div>
    </main>
  );
}
