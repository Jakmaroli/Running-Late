// What to say on a Jira issue when a delay is applied. Pure: no Forge, no I/O.

import { formatClock, parseInstant } from './replan';
import type { Conflict, ItemChange, ReplanResult, RunEvent } from './types';

export interface IssueComment {
  issueKey: string;
  itemIds: string[];
  /** One short paragraph per line. The first line says what happened; the last gives the reason. */
  lines: string[];
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();
function dayOf(ms: number, tz: string): string {
  let f = dayFormats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' });
    dayFormats.set(tz, f);
  }
  return f.format(new Date(ms));
}

/** "Tue 22 Dec 09:00–10:00", or with both days if the item crosses midnight. */
function span(startIso: string, endIso: string, tz: string): string {
  const s = parseInstant(startIso, 'start');
  const e = parseInstant(endIso, 'end');
  const start = `${dayOf(s, tz)} ${formatClock(s, tz)}`;
  return dayOf(s, tz) === dayOf(e, tz) ? `${start}–${formatClock(e, tz)}` : `${start} – ${dayOf(e, tz)} ${formatClock(e, tz)}`;
}

function movedLine(ch: ItemChange, tz: string): string {
  const old = span(ch.oldStart, ch.oldEnd, tz);
  const next = span(ch.newStart, ch.newEnd, tz);
  const shrink = ch.absorbedMin > 0 ? ` (shortened by ${ch.absorbedMin} min)` : '';
  return ch.shiftMin === 0
    ? `${ch.title}: was ${old}, now ends later: ${next}${shrink}.`
    : `${ch.title}: was ${old}, now ${next}${shrink}.`;
}

function riskLine(c: Conflict, tz: string): string {
  const at = formatClock(parseInstant(c.fixedStart, 'fixedStart'), tz);
  return `${c.title}: fixed at ${at}, but it may start ${c.missedMin} min late (${c.reason}).`;
}

function reasonLine(event: RunEvent, result: ReplanResult): string {
  const target = event.items.find((i) => i.id === result.targetItemId);
  const own = result.changes.find((c) => c.itemId === result.targetItemId);
  const verb = own && own.shiftMin > 0 ? 'is starting' : 'is running';
  return `Reason: “${target?.title ?? 'An item'}” ${verb} ${result.delayMin} min late.`;
}

/**
 * One comment per Jira issue that is linked to an item that moved, ended later, or has a
 * fixed time now at risk. Several items linked to the same issue share one comment.
 * `event` may be the event before or after the change: only titles, names and issue keys are read.
 */
export function buildIssueComments(event: RunEvent, result: ReplanResult): IssueComment[] {
  const tz = event.timezone;
  const keyOf = new Map(event.items.map((i) => [i.id, i.jiraIssueKey?.trim() || '']));
  const byIssue = new Map<string, IssueComment>();
  const entry = (key: string): IssueComment => {
    let c = byIssue.get(key);
    if (!c) {
      c = { issueKey: key, itemIds: [], lines: [`${event.name} is running late.`] };
      byIssue.set(key, c);
    }
    return c;
  };
  for (const ch of result.changes) {
    const key = keyOf.get(ch.itemId);
    if (!key) continue;
    const c = entry(key);
    c.itemIds.push(ch.itemId);
    c.lines.push(movedLine(ch, tz));
  }
  for (const conflict of result.conflicts) {
    const key = keyOf.get(conflict.itemId);
    if (!key) continue;
    const c = entry(key);
    c.itemIds.push(conflict.itemId);
    c.lines.push(riskLine(conflict, tz));
  }
  const reason = reasonLine(event, result);
  return [...byIssue.values()].map((c) => ({ ...c, lines: [...c.lines, reason] }));
}
