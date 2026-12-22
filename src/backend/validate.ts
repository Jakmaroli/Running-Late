// Every resolver payload is checked here. The UI also checks, but the
// backend never trusts it.

import { ItemStatus } from '../engine';
import type { EventInput, ItemInput } from '../shared/eventInput';
import { AppError } from './errors';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const STATUSES: ItemStatus[] = ['upcoming', 'live', 'done'];
export const MAX_DELAY_MIN = 720;

function bad(message: string): never {
  throw new AppError('INVALID_INPUT', message);
}

function asObject(payload: unknown): Record<string, unknown> {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    bad('Request body must be an object');
  }
  return payload as Record<string, unknown>;
}

function id(o: Record<string, unknown>, field: string): string {
  const v = o[field];
  if (typeof v !== 'string' || !ID_RE.test(v)) bad(`${field} must be 1-64 letters, digits, - or _`);
  return v;
}

function version(o: Record<string, unknown>): number {
  const v = o.expectedVersion;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) bad('expectedVersion must be a positive integer');
  return v;
}

export function timezone(o: Record<string, unknown>): string {
  const v = o.timezone;
  if (typeof v !== 'string' || v.length === 0 || v.length > 64) bad('timezone must be an IANA name');
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: v });
  } catch {
    bad(`Unknown timezone "${v}"`);
  }
  return v;
}

export function parseLoadSample(payload: unknown) {
  return { timezone: timezone(asObject(payload)) };
}

export function parseSetStatus(payload: unknown) {
  const o = asObject(payload);
  const status = o.status;
  if (typeof status !== 'string' || !STATUSES.includes(status as ItemStatus)) {
    bad(`status must be one of ${STATUSES.join(', ')}`);
  }
  let alsoDoneItemId: string | undefined;
  if (o.alsoDoneItemId !== undefined) {
    if (status !== 'live') bad('alsoDoneItemId is only allowed when marking an item live');
    alsoDoneItemId = id(o, 'alsoDoneItemId');
  }
  return {
    eventId: id(o, 'eventId'),
    itemId: id(o, 'itemId'),
    status: status as ItemStatus,
    expectedVersion: version(o),
    alsoDoneItemId,
  };
}

export function parsePreview(payload: unknown) {
  const o = asObject(payload);
  const delayMin = o.delayMin;
  if (typeof delayMin !== 'number' || !Number.isInteger(delayMin) || delayMin < 1 || delayMin > MAX_DELAY_MIN) {
    bad(`delayMin must be a whole number from 1 to ${MAX_DELAY_MIN}`);
  }
  return { eventId: id(o, 'eventId'), itemId: id(o, 'itemId'), delayMin };
}

export function parseApply(payload: unknown) {
  return { ...parsePreview(payload), expectedVersion: version(asObject(payload)) };
}

export function parseRescue(payload: unknown) {
  const o = asObject(payload);
  // Not a plain id: it includes a room name. It is only ever compared with options worked out on the server.
  const optionId = o.optionId;
  if (typeof optionId !== 'string' || optionId.length === 0 || optionId.length > 300) {
    throw new AppError('INVALID_INPUT', 'Choose a fix and try again.');
  }
  return { eventId: id(o, 'eventId'), optionId, expectedVersion: version(o) };
}

export function parseUndo(payload: unknown) {
  const o = asObject(payload);
  return { eventId: id(o, 'eventId'), expectedVersion: version(o) };
}

// ---- Create / edit event ----

function malformed(): never {
  throw new AppError('INVALID_INPUT', 'The request was malformed. Reload the page and try again.');
}

const text = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : malformed());
/** Blank or missing numbers arrive as null; they become NaN and fail field validation with a clear message. */
const num = (v: unknown): number => (typeof v === 'number' ? v : v === null || v === undefined ? NaN : malformed());

function parseItemInput(raw: unknown): ItemInput {
  const o = asObject(raw);
  const dependsOn = o.dependsOn === undefined ? [] : o.dependsOn;
  if (!Array.isArray(dependsOn) || dependsOn.some((d) => typeof d !== 'string')) malformed();
  if (typeof o.fixedStart !== 'boolean' && o.fixedStart !== undefined) malformed();
  return {
    id: text(o.id),
    title: text(o.title),
    start: text(o.start),
    durationMin: num(o.durationMin),
    minDurationMin: num(o.minDurationMin),
    location: text(o.location),
    ownerName: text(o.ownerName),
    fixedStart: o.fixedStart === true,
    dependsOn: dependsOn as string[],
    jiraIssueKey: text(o.jiraIssueKey),
  };
}

function parseEventInput(raw: unknown): EventInput {
  const o = asObject(raw);
  if (!Array.isArray(o.items) || o.items.length > 200) malformed();
  return {
    name: text(o.name),
    date: text(o.date),
    timezone: text(o.timezone),
    items: o.items.map(parseItemInput),
  };
}

export function parseCreateEvent(payload: unknown) {
  const o = asObject(payload);
  let replacing: { eventId: string; version: number } | null = null;
  if (o.replacing !== null && o.replacing !== undefined) {
    const r = asObject(o.replacing);
    replacing = { eventId: id(r, 'eventId'), version: version({ expectedVersion: r.version }) };
  }
  return { input: parseEventInput(o.event), replacing };
}

export function parseUpdateEvent(payload: unknown) {
  const o = asObject(payload);
  return { eventId: id(o, 'eventId'), expectedVersion: version(o), event: parseEventInput(o.event) };
}