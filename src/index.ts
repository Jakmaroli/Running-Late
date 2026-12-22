// Resolver entry point for the Custom UI. Every handler validates its
// payload, then returns { ok, data } or { ok: false, error } so the UI
// can always show a readable message instead of a raw exception.

import { randomUUID } from 'node:crypto';
import Resolver from '@forge/resolver';
import type { ApiResult } from './shared/api';
import { AppError } from './backend/errors';
import { forgeKv } from './backend/kv';
import { applyAndComment, rescueAndComment } from './backend/apply';
import { forgeJira } from './backend/jira';
import * as store from './backend/store';
import * as v from './backend/validate';

const resolver = new Resolver();

function handle<T>(fn: (payload: unknown) => Promise<T>) {
  return async ({ payload }: { payload: unknown }): Promise<ApiResult<T>> => {
    try {
      return { ok: true, data: await fn(payload) };
    } catch (err) {
      if (err instanceof AppError) {
        return { ok: false, error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } };
      }
      console.error('Unexpected resolver error', err);
      return { ok: false, error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' } };
    }
  };
}

// Start/end log lines to diagnose a page stuck loading. No user data is logged.
resolver.define('getState', async (req: { payload: unknown }) => {
  const started = Date.now();
  console.log('getState start');
  const res = await handle(() => store.getState(forgeKv))(req);
  console.log(`getState end ok=${res.ok} ms=${Date.now() - started}`);
  return res;
});
resolver.define('loadSample', handle((p) => store.loadSample(forgeKv, v.parseLoadSample(p).timezone, new Date())));
resolver.define('setStatus', handle((p) => store.setStatus(forgeKv, v.parseSetStatus(p), new Date())));
resolver.define('previewDelay', handle((p) => store.previewDelay(forgeKv, v.parsePreview(p))));
resolver.define('applyDelay', handle((p) => applyAndComment(forgeKv, forgeJira, v.parseApply(p), new Date())));
resolver.define('applyRescue', handle((p) => rescueAndComment(forgeKv, forgeJira, v.parseRescue(p), new Date())));
resolver.define('createEvent', handle((p) => {
  const { input, replacing } = v.parseCreateEvent(p);
  return store.createEvent(forgeKv, input, replacing, new Date(), `ev-${randomUUID().slice(0, 8)}`);
}));
resolver.define('updateEvent', handle((p) => store.updateEvent(forgeKv, v.parseUpdateEvent(p), new Date())));
resolver.define('undo', handle((p) => store.undo(forgeKv, v.parseUndo(p), new Date())));

export const handler = resolver.getDefinitions();
