import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';

import type { Logger } from '../logging/logger.js';

/** For adding jobs and for the cache: fail quickly, so the caller can decide what to do. */
export function connectRedis(url: string, logger: Logger): Redis {
  return watch(
    new Redis(url, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      commandTimeout: 2_000,
    }),
    logger,
  );
}

/** For BullMQ workers, which wait on a blocking command and must reconnect for as long as it takes. */
export function connectBlockingRedis(url: string, logger: Logger): Redis {
  return watch(new Redis(url, { maxRetriesPerRequest: null }), logger);
}

/** For a process that listens to channels. Start it with connect(). LiveSubscriber subscribes again by itself. */
export function connectListeningRedis(url: string, logger: Logger): Redis {
  const options = { lazyConnect: true, autoResubscribe: false, maxRetriesPerRequest: null };
  return watch(new Redis(url, { ...options, commandTimeout: 5_000 }), logger);
}

/**
 * Waits for running jobs. Without Redis BullMQ would wait forever, so it is closed at once instead: the
 * jobs return to the queue by themselves, and consumers ignore what they have already done.
 */
export async function closeWorker(worker: Worker, redis: Redis): Promise<void> {
  await worker.close(redis.status !== 'ready');
}

function watch(redis: Redis, logger: Logger): Redis {
  // ioredis reconnects by itself. Without a listener it would print each failure to stderr.
  redis.on('error', (err: Error) => {
    logger.warn({ err }, 'redis connection error');
  });
  return redis;
}
