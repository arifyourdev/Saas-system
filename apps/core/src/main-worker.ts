import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

import { loadWorkerConfig } from './platform/config/config.js';
import { createLogger, nestLogger } from './platform/logging/logger.js';
import { closeOnSignal } from './platform/shutdown.js';
import { WorkerModule } from './worker.module.js';

const config = loadWorkerConfig(process.env);
const logger = createLogger('worker', config.LOG_LEVEL);
const app = await NestFactory.create<NestFastifyApplication>(
  WorkerModule.register(config, logger),
  new FastifyAdapter(),
  {
    logger: nestLogger(logger),
    abortOnError: false,
  },
);
closeOnSignal(app, logger);
// Serves health checks only.
await app.listen(config.WORKER_PORT, '0.0.0.0');
logger.info({ port: config.WORKER_PORT }, 'worker ready');
