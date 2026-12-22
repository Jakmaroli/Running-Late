import { useEffect, useRef, useState } from 'react';
import { buildIssueComments, notifyMessages, shortenedItems } from '../../../src/engine';
import type { ReplanResult, RunEvent } from '../../../src/engine';
import type { CommentResults } from '../../../src/shared/api';
import { clock, minutesText, toMs } from './time';

interface Props {
  /** The event as it was before this delay. */
  event: RunEvent;
  result: ReplanResult;
  mode: 'preview' | 'applied';
  /** What happened with the Jira comments (applied mode). */
  comments?: CommentResults;
  applying?: boolean;
  /** Move focus to the heading when shown. Off when something more urgent takes it. */
  focus?: boolean;
  onApply?: () => void;
  onCancel?: () => void;
  onDismiss?: () => void;
}

/**
 * What a delay does, in priority order: missed fixed times, people to tell,
 * then breaks that were shortened.
 */
export function ImpactPanel({ event, result, mode, comments, applying, focus = true, onApply, onCancel, onDismiss }: Props) {
  const tz = event.timezone;
  const target = event.items.find((i) => i.id === result.targetItemId);
  const messages = notifyMessages(event, result);
  const shortened = shortenedItems(event, result);
  const moved = result.changes.filter((c) => c.itemId !== result.targetItemId);
  const willComment = buildIssueComments(event, result).map((c) => c.issueKey);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Move focus to the panel so keyboard and screen reader users land on the result.
  useEffect(() => {
    if (focus) headingRef.current?.focus();
  }, [mode, result, focus]);

  return (
    <section className={`impact impact-${mode}`} aria-labelledby="impact-title">
      <div className="impact-head">
        <div>
          <h2 id="impact-title" className="impact-title" tabIndex={-1} ref={headingRef}>
            {mode === 'preview' ? 'Preview' : 'Applied'}: +{minutesText(result.delayMin)} on “{target?.title}”
          </h2>
          <p className="subtle">
            {moved.length === 0
              ? 'Nothing else moves.'
              : `${moved.length} other ${moved.length === 1 ? 'item changes' : 'items change'}.`}
            {mode === 'preview' && ' Dashed cards on the timeline show the new times. Nothing is saved yet.'}
          </p>
        </div>
        {mode === 'preview' ? (
          <div className="impact-actions">
            <button type="button" className="btn btn-primary" onClick={onApply} disabled={applying} aria-busy={applying}>
              {applying ? 'Applying…' : 'Apply'}
            </button>
            <button type="button" className="btn btn-subtle" onClick={onCancel} disabled={applying}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className="btn btn-subtle" onClick={onDismiss}>
            Close
          </button>
        )}
      </div>

      <div className="impact-section">
        <h3 className="impact-h3">Fixed times that will be missed</h3>
        {result.conflicts.length === 0 ? (
          <p className="subtle">None. Every fixed item can still start on time.</p>
        ) : (
          <ul className="impact-list">
            {result.conflicts.map((c) => (
              <li key={c.itemId} className="impact-conflict">
                <span className="lozenge lozenge-warning">{c.missedMin} min late</span>{' '}
                <strong>{c.title}</strong> at {clock(toMs(c.fixedStart), tz)}: {c.reason}. Later times assume it starts on
                time.
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="impact-section">
        <h3 className="impact-h3">People to tell</h3>
        {messages.length === 0 && result.unassignedItemIds.length === 0 ? (
          <p className="subtle">No one else is affected.</p>
        ) : (
          <ul className="impact-list">
            {messages.map((m) => (
              <PersonRow key={m.ownerName} name={m.ownerName} text={m.text} canCopy={mode === 'applied'} />
            ))}
            {result.unassignedItemIds.length > 0 && (
              <li className="subtle">
                No owner:{' '}
                {result.unassignedItemIds.map((id) => event.items.find((i) => i.id === id)?.title).join(', ')}
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="impact-section">
        <h3 className="impact-h3">Breaks shortened</h3>
        {shortened.length === 0 ? (
          <p className="subtle">None.</p>
        ) : (
          <ul className="impact-list">
            {shortened.map((s) => (
              <li key={s.itemId}>
                <strong>{s.title}</strong>
                {s.location ? ` (${s.location})` : ''}: {s.oldDurationMin} → {s.newDurationMin} min
              </li>
            ))}
          </ul>
        )}
      </div>

      {mode === 'preview' && willComment.length > 0 && (
        <p className="jira-note">
          On Apply, Running Late will comment on {willComment.join(', ')} in Jira, as you.
        </p>
      )}
      {mode === 'applied' && comments && (comments.posted.length > 0 || comments.failed.length > 0) && (
        <div className="jira-note" role="status">
          {comments.posted.length > 0 && <p>Commented on {comments.posted.join(', ')} in Jira.</p>}
          {comments.failed.length > 0 && (
            <>
              <p className="jira-failed">
                The new plan is saved, but{' '}
                {comments.failed.length === 1 ? 'one comment' : `${comments.failed.length} comments`} couldn’t be posted:
              </p>
              <ul className="jira-failed-list">
                {comments.failed.map((f) => (
                  <li key={f.issueKey}>
                    <strong>{f.issueKey}</strong>: {f.message}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function PersonRow({ name, text, canCopy }: { name: string; text: string; canCopy: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'blocked'>('idle');
  const fallbackRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (state === 'blocked') {
      fallbackRef.current?.focus();
      fallbackRef.current?.select();
    }
    if (state === 'copied') {
      const t = window.setTimeout(() => setState('idle'), 2500);
      return () => window.clearTimeout(t);
    }
  }, [state]);

  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      // Clipboard access is often blocked inside embedded pages: select the text instead.
      setState('blocked');
    }
  };

  return (
    <li className="person">
      <div className="person-head">
        <strong>{name}</strong>
        {canCopy && (
          <button type="button" className="btn btn-default btn-compact" onClick={copy}>
            {state === 'copied' ? 'Copied' : 'Copy message'}
          </button>
        )}
      </div>
      {state === 'blocked' ? (
        <>
          <label className="subtle" htmlFor={`msg-${name}`}>
            Copying is blocked here. The message is selected: press Ctrl+C (or ⌘C) to copy it.
          </label>
          <textarea id={`msg-${name}`} ref={fallbackRef} className="message-fallback" readOnly value={text} rows={3} />
        </>
      ) : (
        <p className="message">{text}</p>
      )}
      <span className="sr-only" role="status">
        {state === 'copied' ? `Message for ${name} copied.` : ''}
      </span>
    </li>
  );
}
