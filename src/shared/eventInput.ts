// The "create / edit event" form: its shape, the validation rules, and conversion to
// and from a stored event. Pure (engine imports only), so the UI can validate for instant
// feedback and the server runs the very same rules as the real check.

import { currentConflicts, instantToZoned, isValidDate, ReplanError, zonedToInstant } from '../engine';
import type { RunEvent } from '../engine';
import type { StoredEvent, StoredItem } from './api';

export const LIMITS = {
  nameMax: 80,
  titleMax: 80,
  textMax: 40,
  maxItems: 60,
  maxDurationMin: 1440,
  maxDependsOn: 20,
} as const;

export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const JIRA_KEY_RE = /^[A-Z][A-Z0-9_]{1,19}-[1-9][0-9]{0,8}$/;

export interface ItemInput {
  /** Stable row id. Rows keep their id when the event is edited. */
  id: string;
  title: string;
  /** Wall-clock time in the event timezone: "YYYY-MM-DDTHH:mm". */
  start: string;
  /** NaN when left blank. */
  durationMin: number;
  minDurationMin: number;
  location: string;
  ownerName: string;
  fixedStart: boolean;
  /** Ids of other rows that must finish first. */
  dependsOn: string[];
  /** Optional, e.g. "OPS-12". Empty means none. */
  jiraIssueKey: string;
}

export interface EventInput {
  name: string;
  /** "YYYY-MM-DD", the day the event starts. Rows carry their own full date. */
  date: string;
  timezone: string;
  items: ItemInput[];
}

/** `row` is the 0-based row index, or null for an error about the event as a whole. */
export interface FieldError {
  row: number | null;
  field: string;
  message: string;
}

function validTimezone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const isWholeMinutes = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/** Find one dependency loop among rows, as a list of row indexes, or null. */
function findDependencyLoop(items: ItemInput[]): number[] | null {
  const index = new Map(items.map((it, i) => [it.id, i]));
  const state = new Map<number, 0 | 1 | 2>();
  const stack: number[] = [];
  const visit = (i: number): number[] | null => {
    state.set(i, 1);
    stack.push(i);
    for (const dep of items[i].dependsOn) {
      const j = index.get(dep);
      if (j === undefined) continue;
      const s = state.get(j) ?? 0;
      if (s === 1) return [...stack.slice(stack.indexOf(j)), j];
      if (s === 0) {
        const found = visit(j);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(i, 2);
    return null;
  };
  for (let i = 0; i < items.length; i++) {
    if ((state.get(i) ?? 0) === 0) {
      const found = visit(i);
      if (found) return found;
    }
  }
  return null;
}

export function validateEventInput(input: EventInput): FieldError[] {
  const errors: FieldError[] = [];
  const add = (row: number | null, field: string, message: string) => errors.push({ row, field, message });

  const name = input.name.trim();
  if (!name) add(null, 'name', 'Enter an event name.');
  else if (name.length > LIMITS.nameMax) add(null, 'name', `Keep the name under ${LIMITS.nameMax} characters.`);
  if (!isValidDate(input.date)) add(null, 'date', 'Enter the event date.');
  if (!validTimezone(input.timezone)) add(null, 'timezone', 'Choose a timezone such as Asia/Kolkata.');

  if (input.items.length === 0) add(null, 'items', 'Add at least one item.');
  if (input.items.length > LIMITS.maxItems) add(null, 'items', `An event can have up to ${LIMITS.maxItems} items.`);

  const ids = new Map<string, number>();
  const tzOk = validTimezone(input.timezone);
  input.items.forEach((it, row) => {
    if (!ID_RE.test(it.id)) add(row, 'id', 'This row has an invalid id. Delete it and add it again.');
    else if (ids.has(it.id)) add(row, 'id', 'This row has the same id as another row. Delete it and add it again.');
    ids.set(it.id, row);

    const title = it.title.trim();
    if (!title) add(row, 'title', 'Enter a title.');
    else if (title.length > LIMITS.titleMax) add(row, 'title', `Keep the title under ${LIMITS.titleMax} characters.`);

    if (tzOk) {
      if (zonedToInstant(it.start, input.timezone) === undefined) add(row, 'start', 'Enter a start date and time.');
    } else if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(it.start)) {
      add(row, 'start', 'Enter a start date and time.');
    }

    if (!isWholeMinutes(it.durationMin, 1, LIMITS.maxDurationMin)) {
      add(row, 'durationMin', `Minutes must be a whole number from 1 to ${LIMITS.maxDurationMin}.`);
    }
    if (!isWholeMinutes(it.minDurationMin, 1, LIMITS.maxDurationMin)) {
      add(row, 'minDurationMin', 'Shortest minutes must be a whole number of at least 1.');
    } else if (isWholeMinutes(it.durationMin, 1, LIMITS.maxDurationMin) && it.minDurationMin > it.durationMin) {
      add(row, 'minDurationMin', 'Shortest minutes can’t be more than minutes.');
    }

    if (it.location.trim().length > LIMITS.textMax) add(row, 'location', `Keep the location under ${LIMITS.textMax} characters.`);
    if (it.ownerName.trim().length > LIMITS.textMax) add(row, 'ownerName', `Keep the owner under ${LIMITS.textMax} characters.`);
    if (it.jiraIssueKey.trim() && !JIRA_KEY_RE.test(it.jiraIssueKey.trim())) {
      add(row, 'jiraIssueKey', 'Use a Jira issue key like OPS-12, or leave it empty.');
    }

    if (it.dependsOn.length > LIMITS.maxDependsOn) add(row, 'dependsOn', `Pick at most ${LIMITS.maxDependsOn} dependencies.`);
  });

  input.items.forEach((it, row) => {
    const seen = new Set<string>();
    for (const dep of it.dependsOn) {
      if (dep === it.id) add(row, 'dependsOn', 'An item can’t depend on itself.');
      else if (!ids.has(dep)) add(row, 'dependsOn', 'It depends on a row that no longer exists.');
      else if (seen.has(dep)) add(row, 'dependsOn', 'The same dependency is listed twice.');
      seen.add(dep);
    }
  });

  // Dependency loops: tell every row in the loop.
  if (errors.every((e) => e.field !== 'dependsOn')) {
    const loop = findDependencyLoop(input.items);
    if (loop) {
      const names = loop.map((i) => `“${input.items[i].title.trim() || `row ${i + 1}`}”`).join(' → ');
      for (const row of new Set(loop)) add(row, 'dependsOn', `This is part of a dependency loop: ${names}.`);
    }
  }

  // Dependencies that contradict the order of items in one room: only the engine can tell.
  if (errors.length === 0) {
    try {
      currentConflicts(inputToEvent(input, 'check'));
    } catch (err) {
      if (err instanceof ReplanError) add(null, 'items', err.message);
      else throw err;
    }
  }
  return errors;
}

/** Build a bare run-of-show from the form. Assumes the input has already passed field checks. */
export function inputToEvent(input: EventInput, id: string): RunEvent {
  return {
    id,
    name: input.name.trim(),
    timezone: input.timezone,
    items: input.items.map((it) => {
      const start = zonedToInstant(it.start, input.timezone) ?? 0;
      return {
        id: it.id,
        title: it.title.trim(),
        plannedStart: new Date(start).toISOString(),
        durationMin: it.durationMin,
        minDurationMin: it.minDurationMin,
        ownerName: it.ownerName.trim(),
        location: it.location.trim(),
        dependsOn: it.dependsOn,
        fixedStart: it.fixedStart,
        status: 'upcoming' as const,
        ...(it.jiraIssueKey.trim() ? { jiraIssueKey: it.jiraIssueKey.trim() } : {}),
      };
    }),
  };
}

/**
 * Turn validated form input into a stored event.
 * When editing, an item that keeps its id keeps its status; it keeps its original plan too
 * unless the start or length was changed in the form (then the new values become the plan).
 */
export function inputToStored(
  input: EventInput,
  id: string,
  version: number,
  now: Date,
  existing?: StoredEvent,
): StoredEvent {
  const bare = inputToEvent(input, id);
  const before = new Map((existing?.items ?? []).map((i) => [i.id, i]));
  const items: StoredItem[] = bare.items.map((it) => {
    const old = before.get(it.id);
    const unchanged =
      old !== undefined &&
      Date.parse(old.plannedStart) === Date.parse(it.plannedStart) &&
      old.durationMin === it.durationMin;
    return {
      ...it,
      status: old?.status ?? 'upcoming',
      originalStart: unchanged ? old.originalStart : it.plannedStart,
      originalDurationMin: unchanged ? old.originalDurationMin : it.durationMin,
    };
  });
  return { ...bare, items, version, updatedAt: now.toISOString() };
}

/** Fill the form from a stored event (for editing). Times are shown in the event's timezone. */
export function eventToInput(event: StoredEvent): EventInput {
  const rows: ItemInput[] = event.items.map((i) => ({
    id: i.id,
    title: i.title,
    start: instantToZoned(Date.parse(i.plannedStart), event.timezone),
    durationMin: i.durationMin,
    minDurationMin: i.minDurationMin,
    location: i.location,
    ownerName: i.ownerName,
    fixedStart: i.fixedStart,
    dependsOn: [...i.dependsOn],
    jiraIssueKey: i.jiraIssueKey ?? '',
  }));
  const first = rows.map((r) => r.start).sort()[0] ?? '';
  return { name: event.name, date: first.slice(0, 10), timezone: event.timezone, items: rows };
}
