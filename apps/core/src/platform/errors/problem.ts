import { HttpException } from '@nestjs/common';
import type { Problem, ProblemCode } from '@saas/contracts';

import { AppError } from './app-error.js';

const problems: Record<ProblemCode, [status: number, title: string]> = {
  validation_failed: [400, 'Some fields are invalid'],
  malformed_request: [400, 'The request could not be read'],
  unauthenticated: [401, 'Sign in to continue'],
  invalid_credentials: [401, 'Those sign-in details are not correct'],
  invalid_link: [400, 'This link is invalid or has expired'],
  reauthentication_required: [403, 'Confirm it is you to continue'],
  mfa_required: [403, 'This organization requires two-step sign-in'],
  forbidden: [403, 'You do not have permission to do this'],
  not_found: [404, 'Not found'],
  method_not_allowed: [405, 'Method not allowed'],
  conflict: [409, 'This already exists'],
  version_conflict: [412, 'Someone else changed this first'],
  version_required: [428, 'Send the version you edited in If-Match'],
  invalid_reference: [422, 'A linked item does not exist'],
  rule_violated: [422, 'This is not allowed in the current state'],
  payload_too_large: [413, 'The request is too large'],
  unsupported_media_type: [415, 'Unsupported content type'],
  limit_reached: [403, 'The plan of this organization does not allow more'],
  payment_failed: [402, 'The payment did not go through'],
  idempotency_key_reused: [422, 'This Idempotency-Key was used for a different request'],
  request_in_progress: [409, 'The first attempt of this request is still running'],
  already_applied: [409, 'This request already went through, but its answer was lost'],
  rate_limited: [429, 'Too many requests'],
  unavailable: [503, 'Temporarily unavailable, please retry'],
  internal_error: [500, 'Something went wrong'],
};

/** For errors raised by the framework, which carry a status but none of our codes. */
const codeForStatus: Record<number, ProblemCode> = {
  400: 'malformed_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
  503: 'unavailable',
};

/** https://www.postgresql.org/docs/18/errcodes-appendix.html */
const codeForSqlState: Record<string, ProblemCode> = {
  '23505': 'conflict', // unique_violation
  '23P01': 'conflict', // exclusion_violation
  '23503': 'invalid_reference', // foreign_key_violation
  '23514': 'rule_violated', // check_violation, also raised by our triggers
  '40001': 'unavailable', // serialization_failure, after our own retries
  '40P01': 'unavailable', // deadlock_detected, after our own retries
  '53300': 'unavailable', // too_many_connections
  '22008': 'malformed_request', // datetime_field_overflow: a cursor edited to say the 30th of February
  '22021': 'malformed_request', // character_not_in_repertoire: a zero character, which text cannot hold
  '22P05': 'malformed_request', // untranslatable_character, the same inside JSON
  '57014': 'unavailable', // query_canceled: statement timeout
  '57P01': 'unavailable', // admin_shutdown: failover
  '57P02': 'unavailable', // crash_shutdown
  '57P03': 'unavailable', // cannot_connect_now: starting up
  '08006': 'unavailable', // connection_failure
  '08P01': 'unavailable', // protocol_violation, which PgBouncer uses for everything, such as a lost connection
};

/** Raised before or instead of an answer from PostgreSQL. */
const connectionFailure =
  /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|EPIPE|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timeout exceeded|read timeout|Connection terminated|not queryable/;

/** Whether a database rule with this name refused the change. Lets a use case explain it better. */
export function isConstraint(error: unknown, name: string): boolean {
  return error instanceof Error && (error as { constraint?: unknown }).constraint === name;
}

/** Turns refusals by named database rules into an answer that says what is wrong. */
export async function explaining<T>(
  rules: Record<string, readonly [ProblemCode, detail: string]>,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const name = error instanceof Error ? (error as { constraint?: unknown }).constraint : undefined;
    const rule = typeof name === 'string' ? rules[name] : undefined;
    throw rule ? new AppError(...rule) : error;
  }
}

export function toProblem(error: unknown, requestId: string): Problem {
  const code = classify(error);
  const [status, title] = problems[code];
  return {
    type: 'about:blank',
    title,
    status,
    code,
    ...(error instanceof AppError && error.detail !== undefined && { detail: error.detail }),
    ...(error instanceof AppError && error.errors && { errors: error.errors }),
    requestId,
  };
}

function classify(error: unknown): ProblemCode {
  if (error instanceof AppError) return error.code;
  if (error instanceof HttpException) return codeForStatus[error.getStatus()] ?? 'internal_error';
  if (!(error instanceof Error)) return 'internal_error';
  const { code, statusCode } = error as { code?: unknown; statusCode?: unknown };
  // Fastify's own errors, such as a body that is not JSON.
  if (typeof statusCode === 'number') return codeForStatus[statusCode] ?? 'internal_error';
  if (typeof code === 'string' && codeForSqlState[code]) return codeForSqlState[code];
  return connectionFailure.test(`${String(code)} ${error.message}`) ? 'unavailable' : 'internal_error';
}
