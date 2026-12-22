// Posting comments on Jira issues. Only this file imports @forge/api.
// Comments are posted as the person who clicked Apply (asUser), so Jira's own
// "Add comments" permission decides whether it is allowed.

import api, { route } from '@forge/api';
import type { IssueComment } from '../engine';
import type { CommentResults } from '../shared/api';

export type CommentOutcome = { ok: true } | { ok: false; message: string };

export interface Jira {
  addComment(issueKey: string, text: string[]): Promise<CommentOutcome>;
}

/** Atlassian Document Format: one paragraph per line. */
export function toAdf(lines: string[]) {
  return {
    type: 'doc',
    version: 1,
    content: lines.map((line, i) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line, ...(i === 0 ? { marks: [{ type: 'strong' }] } : {}) }],
    })),
  };
}

/** Plain-language reason for a failed request. */
export function describeStatus(status: number): string {
  if (status === 401 || status === 403) return 'you don’t have permission to comment on it';
  if (status === 404) return 'it wasn’t found, or you can’t see it';
  if (status === 400) return 'Jira rejected the comment';
  if (status === 413) return 'it has too many comments';
  if (status === 429) return 'Jira is rate limiting requests, try again shortly';
  return `Jira returned an error (${status})`;
}

export const forgeJira: Jira = {
  async addComment(issueKey, lines) {
    try {
      const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ body: toAdf(lines) }),
      });
      if (res.status >= 200 && res.status < 300) return { ok: true };
      return { ok: false, message: describeStatus(res.status) };
    } catch {
      return { ok: false, message: 'Jira couldn’t be reached' };
    }
  },
};

/** The most issues commented on in one Apply, so one click can't flood Jira or run out of time. */
export const MAX_COMMENTS = 20;
const BATCH = 5;

/** Post each comment. Never throws: every failure is reported by issue key. */
export async function postComments(jira: Jira, comments: IssueComment[]): Promise<CommentResults> {
  const results: CommentResults = { posted: [], failed: [] };
  const todo = comments.slice(0, MAX_COMMENTS);
  for (const skipped of comments.slice(MAX_COMMENTS)) {
    results.failed.push({ issueKey: skipped.issueKey, message: `skipped: only ${MAX_COMMENTS} issues are commented on per Apply` });
  }
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const outcomes = await Promise.all(
      batch.map(async (c) => {
        try {
          return await jira.addComment(c.issueKey, c.lines);
        } catch {
          return { ok: false, message: 'Jira couldn’t be reached' } as CommentOutcome;
        }
      }),
    );
    outcomes.forEach((o, k) => {
      if (o.ok) results.posted.push(batch[k].issueKey);
      else results.failed.push({ issueKey: batch[k].issueKey, message: o.message });
    });
  }
  return results;
}
