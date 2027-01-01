import { Catch, Inject, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { LOGGER, type Logger } from '../logging/logger.js';
import { AppError } from './app-error.js';
import { toProblem } from './problem.js';

@Catch()
export class ProblemFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<FastifyRequest>();
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    const problem = toProblem(error, request.id);
    // A refusal with a time to come back was meant, and there can be hundreds of them a second.
    const refused = error instanceof AppError && error.retryAfterSeconds !== undefined;
    if (problem.status >= 500 && !refused) this.logger.error({ err: error }, 'request failed');
    if (problem.status === 401) void reply.header('www-authenticate', 'Bearer');
    if (refused) {
      void reply.header('retry-after', String(error.retryAfterSeconds));
    }
    void reply.status(problem.status).type('application/problem+json').send(problem);
  }
}
