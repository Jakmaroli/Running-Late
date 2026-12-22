// Every resolver payload is checked here. The UI also checks, but the
// backend never trusts it.

import { ItemStatus } from '../engine';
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

export function parseUndo(payload: unknown) {
  const o = asObject(payload);
  return { eventId: id(o, 'eventId'), expectedVersion: version(o) };
}
