import type { LoggerService } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import { pino, stdSerializers, type DestinationStream, type Logger } from 'pino';

import { workContext } from '../context/work-context.js';
import { version } from '../version.js';

export type { Logger };

export const LOGGER = Symbol('LOGGER');

const secretNames = ['authorization', 'cookie', 'password', 'token', 'refreshToken', 'secret', 'apiKey'];

export function createLogger(service: string, level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: { service, version },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      // A safety net, not permission to log these.
      redact: secretNames.flatMap((name) => [name, `*.${name}`, `*.*.${name}`]),
      serializers: { err: serializeError },
      mixin: () => {
        const span = trace.getActiveSpan()?.spanContext();
        return { ...workContext.getStore(), ...(span && { traceId: span.traceId, spanId: span.spanId }) };
      },
    },
    destination ?? pino.destination({ sync: false }),
  );
}

/** PostgreSQL puts row values in `detail` and `where`, for example the duplicate email address. */
function serializeError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const { type, message, stack } = stdSerializers.err(error);
  const { code, constraint, table } = error as { code?: unknown; constraint?: unknown; table?: unknown };
  return { type, message, stack, code, constraint, table };
}

/** Sends the framework's own messages through the same logger. */
export function nestLogger(logger: Logger): LoggerService {
  const at =
    (level: 'debug' | 'info' | 'warn' | 'error') =>
    (message: unknown, ...rest: unknown[]) => {
      const context = rest.at(-1);
      logger[level]({ context, ...(message instanceof Error && { err: message }) }, String(message));
    };
  // Nest announces every route and module at "log" level. That is debug detail in production.
  return {
    log: at('debug'),
    debug: at('debug'),
    verbose: at('debug'),
    warn: at('warn'),
    error: at('error'),
    fatal: at('error'),
  };
}
