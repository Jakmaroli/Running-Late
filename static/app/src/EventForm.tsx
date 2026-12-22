import { useEffect, useRef, useState } from 'react';
import { instantToZoned, zonedToInstant } from '../../../src/engine';
import { validateEventInput } from '../../../src/shared/eventInput';
import type { EventInput, FieldError, ItemInput } from '../../../src/shared/eventInput';
import { ApiError } from './api';

interface RowState {
  id: string;
  title: string;
  start: string;
  durationMin: string;
  minDurationMin: string;
  location: string;
  ownerName: string;
  fixedStart: boolean;
  dependsOn: string[];
  jiraIssueKey: string;
}

interface Props {
  mode: 'create' | 'edit';
  initial: EventInput;
  /** Set when saving would replace an existing event: its name, shown in the warning. */
  replacingName?: string;
  onSubmit: (input: EventInput) => Promise<void>;
  onCancel: () => void;
}

const newRowId = () => `r-${crypto.randomUUID().slice(0, 8)}`;
const toNumber = (s: string) => (s.trim() === '' ? NaN : Number(s));

function timezones(): string[] {
  const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone');
  return list && list.length > 0 ? list : ['UTC', 'Asia/Kolkata', 'Europe/London', 'America/New_York', 'America/Los_Angeles'];
}

function toRow(it: ItemInput): RowState {
  return { ...it, durationMin: String(it.durationMin), minDurationMin: String(it.minDurationMin) };
}

function toInput(name: string, date: string, timezone: string, rows: RowState[]): EventInput {
  return {
    name,
    date,
    timezone,
    items: rows.map((r) => ({
      ...r,
      durationMin: toNumber(r.durationMin),
      minDurationMin: toNumber(r.minDurationMin),
    })),
  };
}

const COLUMNS: { field: string; label: string; optional?: boolean }[] = [
  { field: 'title', label: 'Title' },
  { field: 'start', label: 'Start' },
  { field: 'durationMin', label: 'Minutes' },
  { field: 'minDurationMin', label: 'Shortest minutes' },
  { field: 'location', label: 'Location' },
  { field: 'ownerName', label: 'Owner' },
  { field: 'fixedStart', label: 'Fixed time' },
  { field: 'dependsOn', label: 'Depends on' },
  { field: 'jiraIssueKey', label: 'Jira issue', optional: true },
];

export function EventForm({ mode, initial, replacingName, onSubmit, onCancel }: Props) {
  const [name, setName] = useState(initial.name);
  const [date, setDate] = useState(initial.date);
  const [timezone, setTimezone] = useState(initial.timezone);
  const [rows, setRows] = useState<RowState[]>(() => initial.items.map(toRow));
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const zones = useRef(timezones());

  useEffect(() => nameRef.current?.focus(), []);

  const edit = (index: number, patch: Partial<RowState>) => {
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, ...patch } : r)));
    // Clear that row's errors for the fields being changed, so they don't linger once fixed.
    setErrors((es) => es.filter((e) => !(e.row === index && Object.keys(patch).includes(e.field))));
    setConfirming(false);
  };

  const changeDate = (next: string) => {
    // Rows on the old date move with it, so changing the date doesn't strand them.
    setRows((rs) => rs.map((r) => (date && r.start.startsWith(`${date}T`) ? { ...r, start: `${next}${r.start.slice(10)}` } : r)));
    setDate(next);
    setErrors((es) => es.filter((e) => e.field !== 'date'));
    setConfirming(false);
  };

  const addRow = () => {
    setConfirming(false);
    setRows((rs) => {
      const last = rs[rs.length - 1];
      let start = `${date || initial.date}T09:00`;
      if (last) {
        const lastStart = zonedToInstant(last.start, timezone);
        const lastDur = toNumber(last.durationMin);
        if (lastStart !== undefined && Number.isFinite(lastDur)) {
          start = instantToZoned(lastStart + lastDur * 60_000, timezone);
        }
      }
      return [
        ...rs,
        {
          id: newRowId(),
          title: '',
          start,
          durationMin: '60',
          minDurationMin: '60',
          location: last?.location ?? '',
          ownerName: '',
          fixedStart: false,
          dependsOn: [],
          jiraIssueKey: '',
        },
      ];
    });
  };

  const deleteRow = (index: number) => {
    const removed = rows[index].id;
    setConfirming(false);
    setRows((rs) =>
      rs
        .filter((_, i) => i !== index)
        .map((r) => ({ ...r, dependsOn: r.dependsOn.filter((d) => d !== removed) })),
    );
    // Row numbers shift, so old row errors no longer line up. They are recomputed on the next save.
    setErrors([]);
  };

  const showErrors = (list: FieldError[], message: string | null) => {
    setErrors(list);
    setFormError(message);
    setConfirming(false);
    window.setTimeout(() => summaryRef.current?.focus(), 0);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const input = toInput(name, date, timezone, rows);
    const problems = validateEventInput(input);
    if (problems.length > 0) {
      showErrors(problems, null);
      return;
    }
    if (replacingName && mode === 'create' && !confirming) {
      setFormError(null);
      setConfirming(true);
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await onSubmit(input);
    } catch (err) {
      if (err instanceof ApiError && err.details && err.details.length > 0) showErrors(err.details, err.message);
      else showErrors([], err instanceof ApiError ? err.message : 'Saving failed. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const forRow = (i: number) => errors.filter((e) => e.row === i);
  const fieldError = (i: number, field: string) => forRow(i).find((e) => e.field === field);
  const general = errors.filter((e) => e.row === null && !['name', 'date', 'timezone'].includes(e.field));
  const topError = (field: string) => errors.find((e) => e.row === null && e.field === field);

  const rowTitle = (r: RowState, i: number) => `${i + 1}. ${r.title.trim() || 'Untitled'}`;
  const heading = mode === 'create' ? 'New event' : 'Edit event';

  return (
    <form className="event-form" onSubmit={submit} noValidate aria-labelledby="form-title">
      <h2 id="form-title" className="form-title">
        {heading}
      </h2>

      {replacingName && mode === 'create' && (
        <div className="banner banner-warning" role="note">
          <p>
            Saving a new event replaces <strong>“{replacingName}”</strong>, including its timeline and any changes made
            to it. This can’t be undone.
          </p>
        </div>
      )}
      {mode === 'edit' && (
        <p className="subtle">
          Items you don’t change keep their history. If you change an item’s start or minutes, the new values become
          that item’s plan.
        </p>
      )}

      {(formError || errors.length > 0) && (
        <div className="banner banner-error" role="alert" tabIndex={-1} ref={summaryRef}>
          <div>
            <p className="banner-title">{formError ?? 'Fix the highlighted fields and save again.'}</p>
            {general.length > 0 && (
              <ul className="banner-list">
                {general.map((g, i) => (
                  <li key={i}>{g.message}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className="form-details">
        <div className="field">
          <label htmlFor="ev-name">Event name</label>
          <input
            id="ev-name"
            ref={nameRef}
            value={name}
            maxLength={120}
            aria-invalid={topError('name') ? true : undefined}
            aria-describedby={topError('name') ? 'ev-name-err' : undefined}
            onChange={(e) => {
              setName(e.target.value);
              setErrors((es) => es.filter((x) => x.field !== 'name'));
            }}
          />
          {topError('name') && (
            <p id="ev-name-err" className="field-error">
              {topError('name')!.message}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="ev-date">Date</label>
          <input
            id="ev-date"
            type="date"
            value={date}
            aria-invalid={topError('date') ? true : undefined}
            aria-describedby={topError('date') ? 'ev-date-err' : undefined}
            onChange={(e) => changeDate(e.target.value)}
          />
          {topError('date') && (
            <p id="ev-date-err" className="field-error">
              {topError('date')!.message}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="ev-tz">Timezone</label>
          <input
            id="ev-tz"
            list="tz-list"
            value={timezone}
            readOnly={mode === 'edit'}
            aria-invalid={topError('timezone') ? true : undefined}
            aria-describedby={topError('timezone') ? 'ev-tz-err' : mode === 'edit' ? 'ev-tz-note' : undefined}
            onChange={(e) => {
              setTimezone(e.target.value);
              setErrors((es) => es.filter((x) => x.field !== 'timezone'));
            }}
          />
          <datalist id="tz-list">
            {zones.current.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
          {mode === 'edit' && (
            <p id="ev-tz-note" className="subtle small">
              The timezone can’t be changed after the event is created.
            </p>
          )}
          {topError('timezone') && (
            <p id="ev-tz-err" className="field-error">
              {topError('timezone')!.message}
            </p>
          )}
        </div>
      </div>

      <h3 className="form-h3">Items</h3>
      <p className="subtle small">
        Start times are in {timezone || 'the event timezone'}. “Shortest minutes” is how short a flexible item (such as a
        break) can be squeezed when something runs late; use the same number as Minutes if it can’t shrink.
      </p>

      <div className="table-wrap">
        <table className="items-table">
          <thead>
            <tr>
              <th scope="col" className="col-n">
                #
              </th>
              {COLUMNS.map((c) => (
                <th key={c.field} scope="col">
                  {c.label}
                  {c.optional && <span className="subtle"> (optional)</span>}
                </th>
              ))}
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const errs = forRow(i);
              const err = (f: string) => fieldError(i, f);
              const aria = (f: string, label: string) => ({
                'aria-label': `${label}, row ${i + 1}`,
                'aria-invalid': err(f) ? true : undefined,
                'aria-describedby': errs.length ? `row-err-${i}` : undefined,
              });
              return (
                <RowGroup key={r.id}>
                  <tr className={errs.length ? 'row-has-error' : undefined}>
                    <td className="col-n">{i + 1}</td>
                    <td>
                      <input className="w-title" value={r.title} maxLength={120} {...aria('title', 'Title')} onChange={(e) => edit(i, { title: e.target.value })} />
                    </td>
                    <td>
                      <input type="datetime-local" value={r.start} {...aria('start', 'Start')} onChange={(e) => edit(i, { start: e.target.value })} />
                    </td>
                    <td>
                      <input className="w-num" inputMode="numeric" value={r.durationMin} {...aria('durationMin', 'Minutes')} onChange={(e) => edit(i, { durationMin: e.target.value })} />
                    </td>
                    <td>
                      <input className="w-num" inputMode="numeric" value={r.minDurationMin} {...aria('minDurationMin', 'Shortest minutes')} onChange={(e) => edit(i, { minDurationMin: e.target.value })} />
                    </td>
                    <td>
                      <input className="w-loc" value={r.location} maxLength={80} {...aria('location', 'Location')} onChange={(e) => edit(i, { location: e.target.value })} />
                    </td>
                    <td>
                      <input className="w-loc" value={r.ownerName} maxLength={80} {...aria('ownerName', 'Owner')} onChange={(e) => edit(i, { ownerName: e.target.value })} />
                    </td>
                    <td className="col-check">
                      <input type="checkbox" checked={r.fixedStart} aria-label={`Fixed time, row ${i + 1}`} onChange={(e) => edit(i, { fixedStart: e.target.checked })} />
                    </td>
                    <td>
                      <details className="deps">
                        <summary aria-label={`Depends on, row ${i + 1}: ${r.dependsOn.length} selected`}>
                          {r.dependsOn.length === 0 ? 'None' : `${r.dependsOn.length} selected`}
                        </summary>
                        <div className="deps-list" role="group" aria-label={`Depends on, row ${i + 1}`}>
                          {rows.every((o) => o.id === r.id) && <span className="subtle">No other rows</span>}
                          {rows.map((o, j) =>
                            o.id === r.id ? null : (
                              <label key={o.id} className="deps-option">
                                <input
                                  type="checkbox"
                                  checked={r.dependsOn.includes(o.id)}
                                  onChange={(e) =>
                                    edit(i, {
                                      dependsOn: e.target.checked ? [...r.dependsOn, o.id] : r.dependsOn.filter((d) => d !== o.id),
                                    })
                                  }
                                />
                                {rowTitle(o, j)}
                              </label>
                            ),
                          )}
                        </div>
                      </details>
                    </td>
                    <td>
                      <input className="w-key" value={r.jiraIssueKey} maxLength={30} placeholder="OPS-12" {...aria('jiraIssueKey', 'Jira issue')} onChange={(e) => edit(i, { jiraIssueKey: e.target.value.toUpperCase() })} />
                    </td>
                    <td>
                      <button type="button" className="btn btn-subtle" aria-label={`Delete row ${i + 1}: ${r.title.trim() || 'Untitled'}`} onClick={() => deleteRow(i)}>
                        Delete
                      </button>
                    </td>
                  </tr>
                  {errs.length > 0 && (
                    <tr className="row-errors">
                      <td />
                      <td colSpan={COLUMNS.length + 1} id={`row-err-${i}`}>
                        <ul>
                          {errs.map((e, k) => (
                            <li key={k}>
                              <strong>{COLUMNS.find((c) => c.field === e.field)?.label ?? 'Row'}:</strong> {e.message}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  )}
                </RowGroup>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="form-actions">
        <button type="button" className="btn btn-default" onClick={addRow} disabled={submitting}>
          Add row
        </button>
      </div>

      {confirming ? (
        <div className="banner banner-warning" role="alertdialog" aria-labelledby="replace-q">
          <p id="replace-q">
            Replace <strong>“{replacingName}”</strong> with “{name.trim()}”? Its timeline and any changes can’t be
            recovered.
          </p>
          <div className="banner-actions">
            <button type="submit" className="btn btn-warning" disabled={submitting} aria-busy={submitting}>
              {submitting ? 'Replacing…' : 'Replace event'}
            </button>
            <button type="button" className="btn btn-subtle" onClick={() => setConfirming(false)} disabled={submitting}>
              Back to form
            </button>
          </div>
        </div>
      ) : (
        <div className="form-actions form-footer">
          <button type="submit" className="btn btn-primary" disabled={submitting} aria-busy={submitting}>
            {submitting ? 'Saving…' : mode === 'create' ? (replacingName ? 'Review and replace' : 'Create event') : 'Save changes'}
          </button>
          <button type="button" className="btn btn-subtle" onClick={onCancel} disabled={submitting}>
            Cancel
          </button>
        </div>
      )}
    </form>
  );
}

/** Lets a table body hold a row plus its error row under one key. */
function RowGroup({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
