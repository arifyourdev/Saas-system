import type { INestApplication } from '@nestjs/common';

import type { Logger } from './logging/logger.js';
import { stopTelemetry } from './telemetry/telemetry.js';

const deadlineMs = 25_000; // ECS sends SIGKILL after 30 s.

/** On a stop signal: finish current requests and jobs, close connections, send the last traces, exit. */
export function closeOnSignal(app: INestApplication, logger: Logger): void {
  let closing = false;
  const close = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'shutting down');
    setTimeout(() => {
      logger.error('shutdown took too long');
      logger.flush();
      process.exit(1);
    }, deadlineMs).unref();
    let code = 0;
    try {
      await app.close();
      await stopTelemetry();
    } catch (err) {
      logger.error({ err }, 'shutdown failed');
      code = 1;
    }
    logger.info('stopped');
    logger.flush();
    process.exit(code);
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void close(signal));
}
