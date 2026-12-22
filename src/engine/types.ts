// Data model for a run-of-show. Pure types: no Forge imports.

export type ItemStatus = 'upcoming' | 'live' | 'done';

export interface EventItem {
  id: string;
  title: string;
  /** ISO-8601 instant with an explicit offset or Z, e.g. 2026-12-22T09:00:00+05:30 */
  plannedStart: string;
  durationMin: number;
  /** Shortest this item may be squeezed to. Equal to durationMin means "cannot shrink". */
  minDurationMin: number;
  ownerName: string;
  location: string;
  /** Ids of items that must finish before this one starts. */
  dependsOn: string[];
  /** Fixed items never move (e.g. a booked keynote, judging, a bus). */
  fixedStart: boolean;
  status: ItemStatus;
  jiraIssueKey?: string;
  /**
   * The plan as first saved. Never changed by a replan. Used to keep the
   * room order stable after items have moved, and to show minutes behind plan.
   * Optional so the engine also works on a bare plan.
   */
  originalStart?: string;
  originalDurationMin?: number;
}

export interface RunEvent {
  id: string;
  name: string;
  /** IANA timezone used for display, e.g. Asia/Kolkata */
  timezone: string;
  items: EventItem[];
}

export interface ScheduledTime {
  itemId: string;
  start: string;
  end: string;
  durationMin: number;
}

export interface ItemChange {
  itemId: string;
  title: string;
  ownerName: string;
  oldStart: string;
  newStart: string;
  oldEnd: string;
  newEnd: string;
  oldDurationMin: number;
  newDurationMin: number;
  /** Minutes the start moved (positive = later). */
  shiftMin: number;
  /** Minutes this flexible item shrank to soak up delay. */
  absorbedMin: number;
}

export interface Conflict {
  itemId: string;
  title: string;
  ownerName: string;
  fixedStart: string;
  /** How many minutes late the item would be reached. */
  missedMin: number;
  /** The item whose new end time causes the miss. */
  causeItemId: string;
  reason: string;
}

export interface Absorption {
  itemId: string;
  minutes: number;
}

export interface NotifyPerson {
  ownerName: string;
  /** Items of theirs that moved, shrank or now have a conflict. */
  itemIds: string[];
}

export interface ReplanResult {
  targetItemId: string;
  delayMin: number;
  /** New times for every item, in input order. */
  schedule: ScheduledTime[];
  /** Only the items whose start, end or duration changed. */
  changes: ItemChange[];
  /** Minutes absorbed by each flexible item that shrank. */
  absorbed: Absorption[];
  conflicts: Conflict[];
  notify: NotifyPerson[];
  /** Changed or conflicting items with no owner. */
  unassignedItemIds: string[];
}

export type ReplanErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_TIME'
  | 'INVALID_TIMEZONE'
  | 'UNKNOWN_ITEM'
  | 'UNKNOWN_DEPENDENCY'
  | 'DUPLICATE_ID'
  | 'ITEM_DONE'
  | 'CYCLE';

export class ReplanError extends Error {
  readonly code: ReplanErrorCode;
  constructor(code: ReplanErrorCode, message: string) {
    super(message);
    this.name = 'ReplanError';
    this.code = code;
  }
}
