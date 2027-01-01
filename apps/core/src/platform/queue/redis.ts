import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';

import type { Logger } from '../logging/logger.js';

// About `socketTimeout`: a computer that disappears does not close its connections. One that stays silent for so long after
// a command is closed and opened again, which finds the successor. Otherwise each command would wait for its own limit,
// until the operating system gives up after a quarter of an hour.

/** For adding jobs and for the cache: fail quickly, so the caller can decide what to do. */
export function connectRedis(url: string, logger: Logger): Redis {
  return watch(
    new Redis(url, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      commandTimeout: 2_000,
      socketTimeout: 2_000,
    }),
    logger,
  );
}

/** For BullMQ workers, which wait on a blocking command and must reconnect for as long as it takes. */
export function connectBlockingRedis(url: string, logger: Logger): Redis {
  // BullMQ waits for up to 10 seconds for a new job.
  return watch(new Redis(url, { maxRetriesPerRequest: null, socketTimeout: 15_000 }), logger);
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
