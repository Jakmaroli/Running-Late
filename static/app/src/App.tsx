import { useCallback, useEffect, useRef, useState } from 'react';
import { view } from '@forge/bridge';
import { findRescue, instantToZoned, replan, ReplanError } from '../../../src/engine';
import type { ItemStatus, ReplanResult, RescueOption, RunEvent } from '../../../src/engine';
import type { CommentResults, EventState } from '../../../src/shared/api';
import { eventToInput } from '../../../src/shared/eventInput';
import type { EventInput } from '../../../src/shared/eventInput';
import { api, ApiError } from './api';
import { EmptyState } from './EmptyState';
import { EventForm } from './EventForm';
import { ImpactPanel } from './ImpactPanel';
import { ItemDetail } from './ItemDetail';
import { RescuedBanner, RescuePanel } from './RescuePanel';
import { StatusBoard } from './StatusBoard';
import { Timeline } from './Timeline';
import { clock, day, endMs, toMs, viewerTimezone } from './time';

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
  const [impact, setImpact] = useState<{ event: RunEvent; result: ReplanResult; comments?: CommentResults } | null>(null);
  const [rescuing, setRescuing] = useState<string | null>(null);
  const [rescued, setRescued] = useState<RescueOption | null>(null);
  const [animate, setAnimate] = useState(false);
  const [screen, setScreen] = useState<'timeline' | 'create' | 'edit'>('timeline');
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
    setRescued(null);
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

  const blankEvent = (): EventInput => {
    const date = instantToZoned(Date.now(), timezone).slice(0, 10);
    return {
      name: '',
      date,
      timezone,
      items: [
        {
          id: `r-${crypto.randomUUID().slice(0, 8)}`,
          title: '',
          start: `${date}T09:00`,
          durationMin: 60,
          minDurationMin: 60,
          location: '',
          ownerName: '',
          fixedStart: false,
          dependsOn: [],
          jiraIssueKey: '',
        },
      ],
    };
  };

  const openForm = (which: 'create' | 'edit') => {
    setNotice(null);
    setPreview(null);
    setPreviewError(null);
    setConfirmReset(false);
    setScreen(which);
  };

  // Saving throws on failure so the form can show the problems beside the rows.
  const saveNewEvent = async (input: EventInput) => {
    const state = await api.createEvent(input, event ? { eventId: event.id, version: event.version } : null);
    showState(state);
    setImpact(null);
    setSelectedId(null);
    setScreen('timeline');
    setAnnouncement(`Event ${input.name.trim()} created.`);
  };

  const saveEventEdits = async (input: EventInput) => {
    if (!event) return;
    const state = await api.updateEvent(event.id, event.version, input);
    showState(state);
    setImpact(null);
    setScreen('timeline');
    setAnnouncement('Event saved.');
  };

  if (screen !== 'timeline' && (screen === 'create' || event)) {
    return (
      <main className="page">
        <EventForm
          key={screen}
          mode={screen}
          initial={screen === 'edit' && event ? eventToInput(event) : blankEvent()}
          replacingName={screen === 'create' ? event?.name : undefined}
          onSubmit={screen === 'edit' ? saveEventEdits : saveNewEvent}
          onCancel={() => setScreen('timeline')}
        />
      </main>
    );
  }

  if (!event) {
    return (
      <main className="page">
        {notice && <NoticeBanner notice={notice} onReload={refresh} onDismiss={() => setNotice(null)} />}
        <EmptyState loading={loadingSample} onLoadSample={loadSample} onNewEvent={() => openForm('create')} />
      </main>
    );
  }

  const selected = event.items.find((i) => i.id === selectedId) ?? null;
  const starts = event.items.map((i) => toMs(i.plannedStart));
  const ends = event.items.map((i) => endMs(i.plannedStart, i.durationMin));
  const firstDay = day(Math.min(...starts), event.timezone);
  const lastDay = day(Math.max(...ends), event.timezone);
  const busy = applying || undoing || saving !== null || rescuing !== null;
  const rescue = conflicts.length > 0 ? findRescue(event) : null;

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
      const { state, result, comments } = await api.applyDelay(event.id, preview.itemId, preview.delayMin, event.version);
      setImpact({ event, result, comments });
      showState(state, true);
      setAnnouncement(`Applied +${preview.delayMin} min. ${result.changes.length} items changed.`);
      if (comments.failed.length > 0) {
        // The plan is saved either way; say exactly which issues did not get a comment.
        const list = comments.failed.map((f) => `${f.issueKey} (${f.message})`).join('; ');
        setNotice({ tone: 'warning', message: `The new plan is saved. Couldn’t comment on: ${list}.`, reload: false });
      }
    } catch (err) {
      showError(err, 'Saving the new times');
    } finally {
      setApplying(false);
    }
  };

  const applyRescue = async (option: RescueOption) => {
    setRescuing(option.id);
    setNotice(null);
    try {
      const { state, option: saved, comments } = await api.applyRescue(event.id, option.id, event.version);
      showState(state, true);
      setImpact(null);
      setRescued(saved);
      setAnnouncement(`${saved.title}. ${saved.effect}`);
      if (comments.failed.length > 0) {
        const f = comments.failed[0];
        setNotice({ tone: 'warning', message: `The fix is saved. Couldn’t comment on ${f.issueKey}: ${f.message}.`, reload: false });
      }
    } catch (err) {
      showError(err, 'Saving the fix');
    } finally {
      setRescuing(null);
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
          <button type="button" className="btn btn-default" onClick={() => openForm('edit')} disabled={busy}>
            Edit event
          </button>
          <button type="button" className="btn btn-default" onClick={() => openForm('create')} disabled={busy}>
            New event
          </button>
          {event.id === SAMPLE_ID && !confirmReset && (
            <button type="button" className="btn btn-subtle" onClick={() => setConfirmReset(true)} disabled={busy}>
              Reset sample
            </button>
          )}
        </div>
      </header>

      <StatusBoard
        event={event}
        conflicts={conflicts}
        now={now}
        behindPlanMin={behindPlanMin}
        busy={busy}
        onReportLate={(id) => {
          if (preview && preview.itemId !== id) setPreview(null);
          setPreviewError(null);
          setSelectedId(id);
        }}
      />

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

      {rescued && !preview && <RescuedBanner option={rescued} onDismiss={() => setRescued(null)} />}

      {rescue && !preview && (
        <RescuePanel
          rescue={rescue}
          event={event}
          timezone={event.timezone}
          applyingId={rescuing}
          busy={busy}
          focus={impact !== null}
          onApply={applyRescue}
        />
      )}
      {conflicts.length > 1 && !preview && (
        <p className="subtle">
          Also at risk:{' '}
          {conflicts
            .filter((c) => c.itemId !== rescue?.conflict.itemId)
            .map((c) => `${c.title} (${c.missedMin} min late)`)
            .join(', ')}
          .
        </p>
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

      <ul className="legend" aria-label="What the card styles mean">
        <li><span className="key key-live" aria-hidden="true" />On now</li>
        <li><span className="key key-flex" aria-hidden="true" />Can shrink</li>
        <li><span className="key key-fixed" aria-hidden="true" />Fixed time</li>
        <li><span className="key key-risk" aria-hidden="true" />Can’t start on time</li>
      </ul>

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
          <ImpactPanel
            event={impact.event}
            result={impact.result}
            comments={impact.comments}
            mode="applied"
            focus={rescue === null}
            onDismiss={() => setImpact(null)}
          />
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
