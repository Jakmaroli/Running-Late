// Typed calls to the resolver. Every resolver returns { ok, data } or
// { ok: false, error }, so failures arrive as ApiError with a readable message.

import { invoke } from '@forge/bridge';
import type { ItemStatus, ReplanResult } from '../../../src/engine';
import type { ApiResult, ApplyResponse, EventState } from '../../../src/shared/api';

export class ApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function call<T>(key: string, payload?: Record<string, unknown>): Promise<T> {
  let res: ApiResult<T>;
  try {
    res = (await invoke(key, payload)) as unknown as ApiResult<T>;
  } catch {
    throw new ApiError('NETWORK', "Couldn't reach Running Late. Check your connection, then try again.");
  }
  if (!res || typeof res !== 'object' || !('ok' in res)) {
    throw new ApiError('INTERNAL', 'Got an unexpected reply. Reload the page and try again.');
  }
  if (!res.ok) throw new ApiError(res.error.code, res.error.message);
  return res.data;
}

export const api = {
  getState: () => call<EventState>('getState'),
  loadSample: (timezone: string) => call<EventState>('loadSample', { timezone }),
  setStatus: (eventId: string, itemId: string, status: ItemStatus, expectedVersion: number, alsoDoneItemId?: string) =>
    call<EventState>('setStatus', {
      eventId,
      itemId,
      status,
      expectedVersion,
      ...(alsoDoneItemId ? { alsoDoneItemId } : {}),
    }),
  previewDelay: (eventId: string, itemId: string, delayMin: number) =>
    call<ReplanResult>('previewDelay', { eventId, itemId, delayMin }),
  applyDelay: (eventId: string, itemId: string, delayMin: number, expectedVersion: number) =>
    call<ApplyResponse>('applyDelay', { eventId, itemId, delayMin, expectedVersion }),
  undo: (eventId: string, expectedVersion: number) => call<EventState>('undo', { eventId, expectedVersion }),
};
