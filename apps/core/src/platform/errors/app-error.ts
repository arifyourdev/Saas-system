import type { ProblemCode } from '@saas/contracts';

export interface FieldError {
  path: string;
  message: string;
}

/**
 * An expected failure. The detail is shown to the client, so write it for them.
 * Anything else that is thrown becomes a 500 with no detail.
 */
export class AppError extends Error {
  constructor(
    readonly code: ProblemCode,
    readonly detail?: string,
    readonly errors?: FieldError[],
    readonly retryAfterSeconds?: number,
  ) {
    super(detail ?? code);
    this.name = 'AppError';
  }
}
