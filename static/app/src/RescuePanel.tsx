import { useEffect, useRef, useState } from 'react';
import type { Rescue, RescueOption, RunEvent } from '../../../src/engine';
import { RescueSketch } from './RescueSketch';
import { clock, toMs } from './time';

interface Props {
  rescue: Rescue;
  event: RunEvent;
  timezone: string;
  /** The option being saved right now. */
  applyingId: string | null;
  busy: boolean;
  /** Move focus here: the miss was caused by the delay just applied. */
  focus: boolean;
  onApply: (option: RescueOption) => void;
}

/** A fixed item will be missed: say so, and offer fixes that have been checked against the whole plan. */
export function RescuePanel({ rescue, event, timezone, applyingId, busy, focus, onApply }: Props) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) titleRef.current?.focus();
  }, [focus]);
  const { conflict, options } = rescue;
  return (
    <section className="rescue" aria-labelledby="rescue-title">
      <div className="rescue-head">
        <h2 id="rescue-title" className="rescue-title" tabIndex={-1} ref={titleRef}>
          {conflict.title} will miss its {clock(toMs(conflict.fixedStart), timezone)} start by {conflict.missedMin} min
        </h2>
        <p>
          {conflict.reason}.{' '}
          {options.length > 0
            ? `${options.length === 1 ? 'This fix has' : 'These fixes have'} been checked against every room and dependency.`
            : 'No single change saves it. Shorten or move an earlier item, or tell the owner now.'}
        </p>
      </div>
      {options.length > 0 && (
        <ol className="rescue-options">
          {options.map((o, i) => (
            <li key={o.id} className="rescue-option">
              {i === 0 && options.length > 1 && <span className="rescue-best">Least disruption</span>}
              <RescueSketch event={event} conflict={conflict} option={o} />
              <span className="rescue-name">{o.title}</span>
              <span className="rescue-cost">{o.cost}</span>
              <button
                type="button"
                className={i === 0 ? 'btn btn-primary' : 'btn btn-default'}
                disabled={busy}
                aria-busy={applyingId === o.id}
                aria-label={`Use this fix: ${o.title}`}
                onClick={() => onApply(o)}
              >
                {applyingId === o.id ? 'Saving…' : 'Use this fix'}
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Shown once a fix is saved: what changed and the message to send. */
export function RescuedBanner({ option, onDismiss }: { option: RescueOption; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(option.message);
      setCopied(true);
    } catch {
      setCopied(false); // Copying can be blocked in embedded pages; the text is on screen to select.
    }
  };
  return (
    <div className="banner banner-success" role="status">
      <div>
        <p className="banner-title">Saved. {option.effect}</p>
        <p>
          {option.ownerName ? `Tell ${option.ownerName}: ` : 'Tell the team: '}“{option.message}”
        </p>
      </div>
      <div className="banner-actions">
        <button type="button" className="btn btn-default" onClick={copy}>
          {copied ? 'Copied' : 'Copy message'}
        </button>
        <button type="button" className="btn btn-subtle" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
