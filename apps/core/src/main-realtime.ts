import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

import { LiveAdapter } from './modules/realtime/index.js';
import { loadRealtimeConfig } from './platform/config/config.js';
import { createLogger, nestLogger } from './platform/logging/logger.js';
import { closeOnSignal } from './platform/shutdown.js';
import { RealtimeModule } from './realtime.module.js';

const config = loadRealtimeConfig(process.env);
const logger = createLogger('realtime', config.LOG_LEVEL);
const app = await NestFactory.create<NestFastifyApplication>(
  RealtimeModule.register(config, logger),
  new FastifyAdapter(),
  { logger: nestLogger(logger), abortOnError: false },
);
app.useWebSocketAdapter(new LiveAdapter(app, config.CORS_ORIGINS));
closeOnSignal(app, logger);
// Serves WebSockets and health checks only.
await app.listen(config.REALTIME_PORT, '0.0.0.0');
logger.info({ port: config.REALTIME_PORT }, 'realtime ready');
