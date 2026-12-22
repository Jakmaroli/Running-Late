// Entry points for the two Rovo agent actions. Both are read-only: they get a handle to storage
// that can only read (see backend/readonly.ts), and the manifest declares both as GET actions.
// The agent can describe the day and try out "what if", but it cannot change the plan.

import { forgeKv } from './backend/kv';
import { eventStatus, parseWhatIf, whatIfLate } from './backend/readonly';

/** Rovo passes the inputs the model chose, plus a `context` object. Neither is trusted for anything but reading. */
export async function getEventStatus(): Promise<unknown> {
  try {
    return await eventStatus(forgeKv, new Date());
  } catch (err) {
    console.error('getEventStatus failed', err);
    return { ok: false, error: 'Running Late could not read the event right now. Try again.' };
  }
}

export async function whatIfLateAction(payload: unknown): Promise<unknown> {
  const input = parseWhatIf(payload);
  if ('error' in input) return { ok: false, error: input.error };
  try {
    return await whatIfLate(forgeKv, input);
  } catch (err) {
    console.error('whatIfLate failed', err);
    return { ok: false, error: 'Running Late could not work that out right now. Try again.' };
  }
}
