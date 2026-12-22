// Typed calls to the resolver. Every resolver returns { ok, data } or
// { ok: false, error }, so failures arrive as ApiError with a readable message.

import { invoke } from '@forge/bridge';
import type { ItemStatus, ReplanResult } from '../../../src/engine';
import type { ApiResult, ApplyResponse, EventState, RescueResponse } from '../../../src/shared/api';
import type { EventInput, FieldError } from '../../../src/shared/eventInput';

export class ApiError extends Error {
  readonly code: string;
  /** Per-row problems from the server, for the event form. */
  readonly details?: FieldError[];
  constructor(code: string, message: string, details?: FieldError[]) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/** How long to wait for a resolver before giving up. */
export const CALL_TIMEOUT_MS = 15_000;

const TIMED_OUT = Symbol('timeout');

/**
 * Call a resolver. `saves` marks calls that change stored data: if one times
 * out we cannot know whether it was saved, so the message says to reload first.
 */
async function call<T>(key: string, payload?: Record<string, unknown>, saves = false): Promise<T> {
  let res: ApiResult<T>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), CALL_TIMEOUT_MS);
    });
    const raced = await Promise.race([invoke(key, payload) as Promise<unknown>, timeout]);
    if (raced === TIMED_OUT) {
      throw new ApiError(
        'TIMEOUT',
        saves
          ? 'Running Late took too long to answer. Your change may have gone through. Reload before trying again.'
          : 'Running Late took too long to answer. Try again.',
      );
    }
    res = raced as ApiResult<T>;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('NETWORK', "Couldn't reach Running Late. Check your connection, then try again.");
  } finally {
    clearTimeout(timer);
  }
  if (!res || typeof res !== 'object' || !('ok' in res)) {
    throw new ApiError('INTERNAL', 'Got an unexpected reply. Reload the page and try again.');
  }
  if (!res.ok) throw new ApiError(res.error.code, res.error.message, res.error.details);
  return res.data;
}

export const api = {
  getState: () => call<EventState>('getState'),
  loadSample: (timezone: string) => call<EventState>('loadSample', { timezone }, true),
  setStatus: (eventId: string, itemId: string, status: ItemStatus, expectedVersion: number, alsoDoneItemId?: string) =>
    call<EventState>(
      'setStatus',
      {
        eventId,
        itemId,
        status,
        expectedVersion,
        ...(alsoDoneItemId ? { alsoDoneItemId } : {}),
      },
      true,
    ),
  previewDelay: (eventId: string, itemId: string, delayMin: number) =>
    call<ReplanResult>('previewDelay', { eventId, itemId, delayMin }),
  applyDelay: (eventId: string, itemId: string, delayMin: number, expectedVersion: number) =>
    call<ApplyResponse>('applyDelay', { eventId, itemId, delayMin, expectedVersion }, true),
  applyRescue: (eventId: string, optionId: string, expectedVersion: number) =>
    call<RescueResponse>('applyRescue', { eventId, optionId, expectedVersion }, true),
  createEvent: (event: EventInput, replacing: { eventId: string; version: number } | null) =>
    call<EventState>('createEvent', { event, replacing }, true),
  updateEvent: (eventId: string, expectedVersion: number, event: EventInput) =>
    call<EventState>('updateEvent', { eventId, expectedVersion, event }, true),
  undo: (eventId: string, expectedVersion: number) => call<EventState>('undo', { eventId, expectedVersion }, true),
};
