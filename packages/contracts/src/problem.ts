import { z } from 'zod';

/** Stable codes that clients may branch on. Titles can change; codes cannot. */
export const problemCodes = [
  'validation_failed',
  'malformed_request',
  'unauthenticated',
  'invalid_credentials',
  'invalid_link',
  'reauthentication_required',
  'mfa_required',
  'forbidden',
  'not_found',
  'method_not_allowed',
  'conflict',
  'version_conflict',
  'version_required',
  'invalid_reference',
  'rule_violated',
  'payload_too_large',
  'unsupported_media_type',
  'limit_reached',
  'payment_failed',
  'idempotency_key_reused',
  'request_in_progress',
  'already_applied',
  'rate_limited',
  'unavailable',
  'internal_error',
] as const;

export type ProblemCode = (typeof problemCodes)[number];

/** Error body for every failed request, in the RFC 9457 format. */
export const problemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    code: z.enum(problemCodes),
    detail: z.string().optional(),
    requestId: z.string(),
    errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  })
  .meta({ id: 'Problem' });

export type Problem = z.infer<typeof problemSchema>;
