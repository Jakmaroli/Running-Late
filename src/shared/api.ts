// Types shared by the resolver and the Custom UI. Types only: no runtime code.

import type { Conflict, EventItem, ReplanResult, RescueOption, RunEvent } from '../engine';
import type { FieldError } from './eventInput';

export interface StoredItem extends EventItem {
  originalStart: string;
  originalDurationMin: number;
}

export interface StoredEvent extends RunEvent {
  items: StoredItem[];
  /** Increases by 1 on every save. A save must name the version it was based on. */
  version: number;
  updatedAt: string;
}

export interface EventState {
  event: StoredEvent | null;
  /** Present when the last change was an Apply and nothing has changed since. */
  undo: { label: string } | null;
  behindPlanMin: number;
  /** Fixed items that currently cannot start on time. */
  conflicts: Conflict[];
}

/** What happened with the Jira comments after an Apply. The saved plan is never affected by these. */
export interface CommentResults {
  posted: string[];
  failed: Array<{ issueKey: string; message: string }>;
}

export interface ApplyResponse {
  state: EventState;
  result: ReplanResult;
  comments: CommentResults;
}

export interface RescueResponse {
  state: EventState;
  option: RescueOption;
  comments: CommentResults;
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; details?: FieldError[] } };
