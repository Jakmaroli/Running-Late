// Resolver entry point for the Custom UI. Every handler validates its
// payload, then returns { ok, data } or { ok: false, error } so the UI
// can always show a readable message instead of a raw exception.

import Resolver from '@forge/resolver';
import type { ApiResult } from './shared/api';
import { AppError } from './backend/errors';
import { forgeKv } from './backend/kv';
import * as store from './backend/store';
import * as v from './backend/validate';

const resolver = new Resolver();

function handle<T>(fn: (payload: unknown) => Promise<T>) {
  return async ({ payload }: { payload: unknown }): Promise<ApiResult<T>> => {
    try {
      return { ok: true, data: await fn(payload) };
    } catch (err) {
      if (err instanceof AppError) return { ok: false, error: { code: err.code, message: err.message } };
      console.error('Unexpected resolver error', err);
      return { ok: false, error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' } };
    }
  };
}

resolver.define('getState', handle(() => store.getState(forgeKv)));
resolver.define('loadSample', handle((p) => store.loadSample(forgeKv, v.parseLoadSample(p).timezone, new Date())));
resolver.define('setStatus', handle((p) => store.setStatus(forgeKv, v.parseSetStatus(p), new Date())));
resolver.define('previewDelay', handle((p) => store.previewDelay(forgeKv, v.parsePreview(p))));
resolver.define('applyDelay', handle((p) => store.applyDelay(forgeKv, v.parseApply(p), new Date())));
resolver.define('undo', handle((p) => store.undo(forgeKv, v.parseUndo(p), new Date())));

export const handler = resolver.getDefinitions();
