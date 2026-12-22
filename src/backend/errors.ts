import type { FieldError } from '../shared/eventInput';

export type AppErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'BUSY'
  | 'NOTHING_TO_UNDO'
  | 'REPLAN_FAILED'
  | 'INTERNAL';

/** An error that is safe to show to the user. */
export class AppError extends Error {
  readonly code: AppErrorCode;
  /** Per-field problems, so the UI can show them beside the row they belong to. */
  readonly details?: FieldError[];
  constructor(code: AppErrorCode, message: string, details?: FieldError[]) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}
