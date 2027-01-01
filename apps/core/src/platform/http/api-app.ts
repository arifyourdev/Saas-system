import { randomUUID } from 'node:crypto';

import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import {
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
  VersioningType,
  type DynamicModule,
} from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { trace } from '@opentelemetry/api';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { Cache } from '../cache/cache.js';
import type { ApiConfig } from '../config/config.js';
import { workContext } from '../context/work-context.js';
import { AppError } from '../errors/app-error.js';
import { ProblemFilter } from '../errors/problem.filter.js';
import { nestLogger, type Logger } from '../logging/logger.js';
import { AccessGuard } from './access.js';
import { IdempotencyInterceptor } from './idempotency.js';
import { limitPressure } from './pressure.js';
import { QuotaGuard } from './quota.js';

/** Builds the API without listening. main, the tests and the OpenAPI generator all start here. */
export async function createApiApp(
  module: DynamicModule,
  config: ApiConfig,
  logger: Logger,
  cache: Cache,
): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    logger: false,
    bodyLimit: 1024 * 1024,
    requestTimeout: 30_000,
    // Longer than a load balancer's idle timeout (60 s), or it may reuse a connection as we close it.
    keepAliveTimeout: 65_000,
    forceCloseConnections: 'idle',
    // Count only our own proxies. Everything further left in X-Forwarded-For was written by the client.
    trustProxy: (_address: string, hop: number) => hop < config.TRUSTED_PROXY_HOPS,
    // One ID for logs, traces and the error the user reports.
    genReqId: () => trace.getActiveSpan()?.spanContext().traceId ?? randomUUID().replaceAll('-', ''),
  });
  const app = await NestFactory.create<NestFastifyApplication>(module, adapter, {
    logger: nestLogger(logger),
    abortOnError: false,
    // The signature of a webhook covers its exact bytes.
    rawBody: true,
  });

  const server = adapter.getInstance();
  server.addHook('onRequest', (request, reply, done) => {
    void reply.header('x-request-id', request.id);
    const context = { requestId: request.id, ip: request.ip };
    const began = performance.now();
    // Not onResponse, which is silent about clients that gave up. They often waited longest of all.
    reply.raw.once('close', () => {
      workContext.run(context, () => {
        logRequest(logger, request, reply, performance.now() - began);
      });
    });
    workContext.run(context, done);
  });

  await app.register(helmet, {
    // Responses are data. If a browser is ever tricked into rendering one, it may load and run nothing.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
  });
  await app.register(cors, {
    origin: config.CORS_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    exposedHeaders: [
      'retry-after',
      'x-request-id',
      'x-ratelimit-limit',
      'x-ratelimit-remaining',
      'idempotency-replayed',
    ],
    // Browsers ask before the first request to each address. This is as long as Chrome remembers the answer.
    maxAge: 7_200,
  });
  // After CORS, so that a browser can read the refusal. Before everything that costs more than the refusal itself.
  limitPressure(server, config.MAX_REQUESTS_AT_ONCE);
  await app.register(cookie);
  await app.register(rateLimit, {
    max: config.RATE_LIMIT_PER_MINUTE,
    timeWindow: 60_000,
    redis: cache.redis,
    nameSpace: 'rate:ip:',
    // General limits fail open: a cache outage should not become an API outage. Login limits will not.
    skipOnError: true,
    // Our own AI service has one address for the work of everyone.
    allowList: (request) => isHealth(request) || isInternal(request),
    errorResponseBuilder: (_request, { after }) => new AppError('rate_limited', `Try again in ${after}`),
  });

  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalGuards(app.get(AccessGuard), app.get(QuotaGuard)); // in this order
  app.useGlobalPipes(
    new StandardSchemaValidationPipe({
      transform: true,
      exceptionFactory: (issues) =>
        new AppError(
          'validation_failed',
          undefined,
          issues.map(({ path = [], message }) => ({
            path: path.map((part) => String(typeof part === 'object' ? part.key : part)).join('.'),
            message,
          })),
        ),
    }),
  );
  // The first is outermost, so it saves responses after the second has filtered them.
  app.useGlobalInterceptors(
    app.get(IdempotencyInterceptor),
    new StandardSchemaSerializerInterceptor(app.get(Reflector)),
  );
  app.useGlobalFilters(new ProblemFilter(logger));
  return app;
}

function logRequest(logger: Logger, request: FastifyRequest, reply: FastifyReply, ms: number): void {
  // Like Nginx: 499 if the client did not wait for the answer.
  const status = reply.raw.writableFinished ? reply.statusCode : 499;
  if (isHealth(request) && status < 400) return;
  // The route pattern rather than the URL: queries can hold search text and other personal data.
  const route = request.routeOptions.url ?? 'unmatched';
  logger.info({ method: request.method, route, status, ms: Math.round(ms) }, 'request');
}

function isInternal(request: FastifyRequest): boolean {
  return request.routeOptions.url?.startsWith('/internal/') ?? false;
}

function isHealth(request: FastifyRequest): boolean {
  return request.routeOptions.url?.startsWith('/health/') ?? false;
}
