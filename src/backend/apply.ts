// Apply a delay, then comment on linked Jira issues. The plan is saved first and is never
// undone by a comment problem: failures are reported per issue instead.

import { buildIssueComments } from '../engine';
import type { ApplyResponse } from '../shared/api';
import { Jira, postComments } from './jira';
import type { Kv } from './kv';
import { applyDelay } from './store';

export async function applyAndComment(
  kv: Kv,
  jira: Jira,
  input: { eventId: string; itemId: string; delayMin: number; expectedVersion: number },
  now: Date,
): Promise<ApplyResponse> {
  const { state, result } = await applyDelay(kv, input, now);
  let comments: ApplyResponse['comments'];
  try {
    comments = await postComments(jira, buildIssueComments(state.event!, result));
  } catch {
    // Neither building nor posting should throw; if one ever does, the saved plan still stands.
    comments = { posted: [], failed: [{ issueKey: 'Jira', message: 'comments could not be sent' }] };
  }
  return { state, result, comments };
}
