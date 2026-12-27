import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

import { AppError } from '../errors/app-error.js';

export function readIdempotencyKey(request: FastifyRequest): string | undefined {
  const key = request.headers['idempotency-key'];
  if (key === undefined || (typeof key === 'string' && /^[\x21-\x7e]{8,200}$/.test(key))) return key;
  throw new AppError('validation_failed', undefined, [
    { path: 'Idempotency-Key', message: 'Send 8 to 200 characters without spaces' },
  ]);
}

/** Only for the few POST routes outside an organization. IdempotencyInterceptor covers all others. */
export const IdempotencyKey = createParamDecorator((_: unknown, context: ExecutionContext) =>
  readIdempotencyKey(context.switchToHttp().getRequest<FastifyRequest>()),
);
