import { problemSchema, type Problem, type ProblemCode } from '@saas/contracts';

/** The API answered, and said no. */
export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    readonly problem: Problem,
    /** When it makes sense to ask again, if the API said so. */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(problem.detail ?? problem.title);
  }

  get code(): ProblemCode {
    return this.problem.code;
  }
}

/** Nothing came back that we understand: no network, or something in between answered. It may still have worked. */
export class NoAnswer extends Error {
  override readonly name = 'NoAnswer';

  constructor(cause?: unknown) {
    super('No answer from the server. Check your connection and try again.', { cause });
  }
}

export async function toError(response: Response): Promise<ApiError | NoAnswer> {
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  const problem = problemSchema.safeParse(body);
  if (!problem.success) return new NoAnswer(`${response.status} without a problem description`);
  const wait = Number(response.headers.get('retry-after') ?? NaN);
  return new ApiError(problem.data, Number.isFinite(wait) ? wait : null);
}

export const isProblem = (error: unknown, ...codes: ProblemCode[]): error is ApiError =>
  error instanceof ApiError && codes.includes(error.code);

/** What to show a person. The reference lets support find the request in the logs. */
export function describeError(error: unknown): string {
  if (error instanceof NoAnswer) return error.message;
  if (!(error instanceof ApiError)) return 'Something went wrong in this page. Reload it and try again.';
  const { code, problem, retryAfterSeconds } = error;
  if (code === 'rate_limited' && retryAfterSeconds !== null) {
    return `${problem.detail ?? problem.title}. Try again in ${waitText(retryAfterSeconds)}.`;
  }
  if (code === 'version_conflict') {
    return 'Someone else changed this in the meantime. You now see their version. Make your change again if it is still needed.';
  }
  if (code === 'internal_error') return `${problem.title}. Reference: ${problem.requestId}`;
  return sentence(problem.detail ?? problem.title);
}

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

function waitText(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.ceil(seconds))} seconds`;
  return `${Math.ceil(seconds / 60)} minutes`;
}
