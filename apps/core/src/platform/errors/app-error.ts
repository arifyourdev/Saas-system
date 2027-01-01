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

/** Refuses what cannot be answered soon, because of what their own organization does, or of what everybody does. */
export function tooMuchAtOnce(whose: 'organization' | 'everybody'): AppError {
  const why =
    whose === 'organization'
      ? 'Your organization is doing too much at once'
      : 'We are very busy at the moment';
  // Not the same moment for all of them.
  const seconds = 1 + Math.floor(Math.random() * 4);
  return new AppError('unavailable', `${why}. Try again shortly`, undefined, seconds);
}
