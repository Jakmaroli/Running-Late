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
  constructor(code: AppErrorCode, message: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}
