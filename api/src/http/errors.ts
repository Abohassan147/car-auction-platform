/**
 * An error whose message is safe to show the caller. Anything else that reaches the
 * error handler is reported as a plain 500.
 */
export class AppError extends Error {
  readonly statusCode: number;
  /** Stable machine-readable code; the client translates by it. */
  readonly code: string;
  /** Extra fields merged into the response body (e.g. retryAfter). */
  readonly details?: Record<string, unknown>;

  constructor(statusCode: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * True when a database error is a unique-constraint violation, optionally on a named
 * constraint. The driver error may be wrapped, so the cause chain is searched.
 */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  for (let current = error, depth = 0; current && depth < 5; depth += 1) {
    const e = current as { code?: unknown; constraint_name?: unknown; cause?: unknown };
    if (e.code === '23505') return constraint === undefined || e.constraint_name === constraint;
    current = e.cause;
  }
  return false;
}
