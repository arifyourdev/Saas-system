import { Module, type DynamicModule, type Type } from '@nestjs/common';

import type { WorkerConfig } from '../config/config.js';
import { CoreDb } from '../database/core-db.js';
import { SystemDb } from '../database/system-db.js';
import { LOGGER, type Logger } from '../logging/logger.js';
import { Maintenance, type MaintenanceTask } from '../maintenance/maintenance.js';
import { connectBlockingRedis, connectRedis } from '../queue/redis.js';
import { ConsumerRunner } from './consumer-runner.js';
import { EVENT_CONSUMERS, type AnyConsumer } from './event.js';
import { EventQueues } from './event-queues.js';
import { OutboxRelay } from './outbox-relay.js';

const MAINTENANCE_TASKS = Symbol('MAINTENANCE_TASKS');

export interface WorkerParts {
  /** Modules that provide the classes below. */
  modules: (DynamicModule | Type)[];
  consumers: Type<AnyConsumer>[];
  tasks: Type<MaintenanceTask>[];
}

/** Everything the worker process does. Modules supply consumers; this runs them. */
@Module({})
export class EventsModule {
  static register(config: WorkerConfig, { modules, consumers, tasks }: WorkerParts): DynamicModule {
    return {
      module: EventsModule,
      global: true,
      imports: modules,
      providers: [
        { provide: EVENT_CONSUMERS, inject: consumers, useFactory: (...list: AnyConsumer[]) => list },
        { provide: MAINTENANCE_TASKS, inject: tasks, useFactory: (...list: MaintenanceTask[]) => list },
        {
          provide: SystemDb,
          inject: [LOGGER],
          useFactory: (logger: Logger) => new SystemDb({ url: config.DATABASE_URL_SYSTEM, size: 5, logger }),
        },
        {
          provide: EventQueues,
          inject: [EVENT_CONSUMERS, LOGGER],
          useFactory: (list: AnyConsumer[], logger: Logger) =>
            new EventQueues(list, connectRedis(config.REDIS_QUEUE_URL, logger)),
        },
        {
          provide: OutboxRelay,
          inject: [SystemDb, EventQueues, LOGGER],
          useFactory: (db: SystemDb, queues: EventQueues, logger: Logger) =>
            new OutboxRelay(db, queues, logger),
        },
        {
          provide: ConsumerRunner,
          inject: [CoreDb, EventQueues, LOGGER],
          useFactory: (db: CoreDb, queues: EventQueues, logger: Logger) =>
            new ConsumerRunner(db, queues, connectBlockingRedis(config.REDIS_QUEUE_URL, logger), logger),
        },
        {
          provide: Maintenance,
          inject: [SystemDb, OutboxRelay, LOGGER, MAINTENANCE_TASKS],
          useFactory: (db: SystemDb, relay: OutboxRelay, logger: Logger, extra: MaintenanceTask[]) =>
            new Maintenance(db, relay, connectBlockingRedis(config.REDIS_QUEUE_URL, logger), logger, extra),
        },
      ],
      exports: [EventQueues],
    };
  }
}
