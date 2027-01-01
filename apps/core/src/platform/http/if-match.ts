import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

import { AppError } from '../errors/app-error.js';

export const ifMatchPattern = /^"(\d{1,9})"$/;

/** The version the client edited, from `If-Match: "3"`. Required, so nobody overwrites a change unseen. */
export const IfMatch = createParamDecorator((_: unknown, context: ExecutionContext): number => {
  const header = context.switchToHttp().getRequest<FastifyRequest>().headers['if-match'];
  const version = ifMatchPattern.exec(header ?? '')?.[1];
  if (!version) throw new AppError('version_required');
  return Number(version);
});
