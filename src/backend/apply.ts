// Apply a delay, then comment on linked Jira issues. The plan is saved first and is never
// undone by a comment problem: failures are reported per issue instead.

import { buildIssueComments } from '../engine';
import type { ApplyResponse, RescueResponse } from '../shared/api';
import { Jira, postComments } from './jira';
import type { Kv } from './kv';
import { applyDelay, applyRescue } from './store';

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

/** Apply a fix for a missed fixed time, then comment on the changed item's issue if it has one. */
export async function rescueAndComment(
  kv: Kv,
  jira: Jira,
  input: { eventId: string; optionId: string; expectedVersion: number },
  now: Date,
): Promise<RescueResponse> {
  const { state, option } = await applyRescue(kv, input, now);
  const issueKey = state.event!.items.find((i) => i.id === option.itemId)?.jiraIssueKey?.trim();
  const comments = issueKey
    ? await postComments(jira, [
        { issueKey, itemIds: [option.itemId], lines: [`${state.event!.name}: plan changed.`, `${option.title}.`, `Reason: ${option.effect}`] },
      ])
    : { posted: [], failed: [] };
  return { state, option, comments };
}
