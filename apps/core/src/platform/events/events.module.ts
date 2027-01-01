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
import { LiveFeed } from './live-feed.js';
import { OutboxRelay } from './outbox-relay.js';

const MAINTENANCE_TASKS = Symbol('MAINTENANCE_TASKS');
const UPKEEP_DB = Symbol('UPKEEP_DB');

export interface WorkerParts {
  /** Modules that provide the classes below. */
  modules: (DynamicModule | Type)[];
  consumers: Type<AnyConsumer>[];
  tasks: Type<MaintenanceTask>[];
  /** Event types that the realtime processes want to hear about. */
  live: readonly string[];
}

/** Everything the worker process does. Modules supply consumers; this runs them. */
@Module({})
export class EventsModule {
  static register(config: WorkerConfig, { modules, consumers, tasks, live }: WorkerParts): DynamicModule {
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
          // Upkeep may be silent for longer: deleting a large organization is one statement of up to half an hour.
          provide: UPKEEP_DB,
          inject: [LOGGER],
          useFactory: (logger: Logger) =>
            new SystemDb({ url: config.DATABASE_URL_SYSTEM, size: 1, logger, answerWithin: 31 * 60_000 }),
        },
        {
          provide: EventQueues,
          inject: [EVENT_CONSUMERS, LOGGER],
          useFactory: (list: AnyConsumer[], logger: Logger) =>
            new EventQueues(list, connectRedis(config.REDIS_QUEUE_URL, logger)),
        },
        {
          provide: LiveFeed,
          inject: [LOGGER],
          useFactory: (logger: Logger) =>
            new LiveFeed(connectRedis(config.REDIS_CACHE_URL, logger), new Set(live), logger),
        },
        {
          provide: OutboxRelay,
          inject: [SystemDb, EventQueues, LiveFeed, LOGGER],
          useFactory: (db: SystemDb, queues: EventQueues, feed: LiveFeed, logger: Logger) =>
            new OutboxRelay(db, queues, feed, logger),
        },
        {
          provide: ConsumerRunner,
          inject: [CoreDb, EventQueues, LOGGER],
          useFactory: (db: CoreDb, queues: EventQueues, logger: Logger) =>
            new ConsumerRunner(db, queues, connectBlockingRedis(config.REDIS_QUEUE_URL, logger), logger),
        },
        {
          provide: Maintenance,
          inject: [UPKEEP_DB, OutboxRelay, LOGGER, MAINTENANCE_TASKS],
          useFactory: (db: SystemDb, relay: OutboxRelay, logger: Logger, extra: MaintenanceTask[]) =>
            new Maintenance(db, relay, connectBlockingRedis(config.REDIS_QUEUE_URL, logger), logger, {
              hasAssistant: config.AI_URL !== undefined,
              extra,
            }),
        },
      ],
      exports: [EventQueues],
    };
  }
}
