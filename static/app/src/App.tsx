import { useCallback, useEffect, useRef, useState } from 'react';
import { view } from '@forge/bridge';
import { replan, ReplanError } from '../../../src/engine';
import type { ItemStatus, ReplanResult, RunEvent } from '../../../src/engine';
import type { EventState } from '../../../src/shared/api';
import { api, ApiError } from './api';
import { EmptyState } from './EmptyState';
import { ImpactPanel } from './ImpactPanel';
import { ItemDetail } from './ItemDetail';
import { Timeline } from './Timeline';
import { clock, day, endMs, minutesText, toMs, viewerTimezone } from './time';

type Load = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'ready'; state: EventState };

interface Notice {
  tone: 'error' | 'warning' | 'success';
  message: string;
  /** Offer a reload when the stored event has moved on under us. */
  reload: boolean;
}

interface Preview {
  itemId: string;
  delayMin: number;
  result: ReplanResult;
}

const SAMPLE_ID = 'sample-hackathon';
const RELOAD_CODES = new Set(['VERSION_CONFLICT', 'NOT_FOUND']);
const ANIMATION_MS = 500;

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
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [impact, setImpact] = useState<{ event: RunEvent; result: ReplanResult } | null>(null);
  const [animate, setAnimate] = useState(false);
  const animTimer = useRef<number | undefined>(undefined);
  const now = useNow();

  /** Show a new saved state. `slide` animates items that moved (Apply/Undo). */
  const showState = (state: EventState, slide = false) => {
    if (slide) {
      window.clearTimeout(animTimer.current);
      setAnimate(true);
      animTimer.current = window.setTimeout(() => setAnimate(false), ANIMATION_MS + 100);
    }
    setLoad({ kind: 'ready', state });
    setPreview(null);
    setPreviewError(null);
  };

  const refresh = useCallback(async () => {
    setNotice(null);
    try {
      const state = await api.getState();
      setLoad({ kind: 'ready', state });
      setPreview(null);
      setImpact(null);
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
    return () => window.clearTimeout(animTimer.current);
  }, [refresh]);

  const showError = (err: unknown, what: string) => {
    if (err instanceof ApiError) {
      // A timed-out save may or may not have been stored, so offer Reload rather than a retry.
      const reload = RELOAD_CODES.has(err.code) || err.code === 'TIMEOUT';
      setNotice({
        tone: err.code === 'BUSY' ? 'warning' : 'error',
        message: reload || err.code === 'BUSY' ? err.message : `${what} failed. ${err.message}`,
        reload,
      });
    } else {
      setNotice({ tone: 'error', message: `${what} failed. Try again.`, reload: false });
    }
  };

  const loadSample = async () => {
    setLoadingSample(true);
    setNotice(null);
    try {
      const state = await api.loadSample(timezone);
      showState(state);
      setImpact(null);
      setSelectedId(null);
      setConfirmReset(false);
      setAnnouncement('Sample event loaded.');
    } catch (err) {
      showError(err, 'Loading the sample');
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
          <button
            type="button"
            className="btn btn-default"
            onClick={() => {
              setLoad({ kind: 'loading' });
              void refresh();
            }}
          >
            Try again
          </button>
        </div>
      </main>
    );
  }

  const { event, conflicts, behindPlanMin, undo: undoInfo } = load.state;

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
  const busy = applying || undoing || saving !== null;

  const setStatus = async (status: ItemStatus, alsoDoneItemId?: string) => {
    if (!selected) return;
    setSaving(status);
    setNotice(null);
    try {
      const state = await api.setStatus(event.id, selected.id, status, event.version, alsoDoneItemId);
      showState(state);
      const other = alsoDoneItemId ? event.items.find((i) => i.id === alsoDoneItemId)?.title : null;
      setAnnouncement(`${selected.title} marked ${status}.${other ? ` ${other} marked done.` : ''}`);
    } catch (err) {
      showError(err, 'Saving the status');
    } finally {
      setSaving(null);
    }
  };

  // Preview runs the engine locally on the saved event: instant, and nothing is saved.
  const startPreview = (delayMin: number) => {
    if (!selected) return;
    setImpact(null);
    try {
      const result = replan(event, selected.id, delayMin);
      setPreview({ itemId: selected.id, delayMin, result });
      setPreviewError(null);
    } catch (err) {
      setPreview(null);
      setPreviewError(err instanceof ReplanError ? err.message : 'Could not work out the new times.');
    }
  };

  const apply = async () => {
    if (!preview) return;
    setApplying(true);
    setNotice(null);
    try {
      // The server recomputes from the stored event at this version, so the saved
      // result matches the preview unless someone else saved first (then it is rejected).
      const { state, result } = await api.applyDelay(event.id, preview.itemId, preview.delayMin, event.version);
      setImpact({ event, result });
      showState(state, true);
      setAnnouncement(`Applied +${preview.delayMin} min. ${result.changes.length} items changed.`);
    } catch (err) {
      showError(err, 'Saving the new times');
    } finally {
      setApplying(false);
    }
  };

  const undo = async () => {
    setUndoing(true);
    setNotice(null);
    try {
      const state = await api.undo(event.id, event.version);
      showState(state, true);
      setImpact(null);
      setNotice({ tone: 'success', message: `Undid ${undoInfo?.label ?? 'the last change'}.`, reload: false });
    } catch (err) {
      showError(err, 'Undo');
    } finally {
      setUndoing(false);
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
          <div className={`behind ${behindPlanMin > 0 ? 'behind-late' : ''}`} role="status">
            <span className="behind-value">
              {behindPlanMin > 0 ? `${minutesText(behindPlanMin)} behind plan` : 'On plan'}
            </span>
          </div>
          {undoInfo && (
            <button
              type="button"
              className="btn btn-default"
              onClick={undo}
              disabled={busy}
              aria-busy={undoing}
              title={`Undo ${undoInfo.label}`}
            >
              {undoing ? 'Undoing…' : 'Undo last change'}
            </button>
          )}
          {event.id === SAMPLE_ID && !confirmReset && (
            <button type="button" className="btn btn-subtle" onClick={() => setConfirmReset(true)} disabled={busy}>
              Reset sample
            </button>
          )}
        </div>
      </header>

      {undoInfo && <p className="subtle undo-hint">Last change: {undoInfo.label}</p>}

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

      {conflicts.length > 0 && !preview && (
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
        preview={preview?.result ?? null}
        animate={animate}
        onSelect={(id) => {
          if (preview && id !== preview.itemId) setPreview(null);
          setPreviewError(null);
          setSelectedId((cur) => (cur === id ? null : id));
        }}
      />

      <div className="panels">
        {selected ? (
          <ItemDetail
            key={selected.id}
            event={event}
            item={selected}
            conflict={conflicts.find((c) => c.itemId === selected.id)}
            saving={saving}
            previewDelay={preview?.itemId === selected.id ? preview.delayMin : null}
            previewError={previewError}
            onSetStatus={setStatus}
            onPreview={startPreview}
            onClose={() => {
              setSelectedId(null);
              setPreview(null);
              setPreviewError(null);
            }}
          />
        ) : (
          <p className="hint subtle">Select an item to mark it live or done, or to say it is running late.</p>
        )}

        {preview && (
          <ImpactPanel
            event={event}
            result={preview.result}
            mode="preview"
            applying={applying}
            onApply={apply}
            onCancel={() => setPreview(null)}
          />
        )}
        {!preview && impact && (
          <ImpactPanel event={impact.event} result={impact.result} mode="applied" onDismiss={() => setImpact(null)} />
        )}
      </div>

      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </main>
  );
}

function NoticeBanner({ notice, onReload, onDismiss }: { notice: Notice; onReload: () => void; onDismiss: () => void }) {
  return (
    <div className={`banner banner-${notice.tone}`} role={notice.tone === 'success' ? 'status' : 'alert'}>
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
    <main className="page" aria-busy="true">
      <p className="skeleton-label subtle" role="status">
        Loading your event…
      </p>
      <div className="skeleton skeleton-head" />
      <div className="skeleton-lanes">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton skeleton-lane" />
        ))}
      </div>
    </main>
  );
}
