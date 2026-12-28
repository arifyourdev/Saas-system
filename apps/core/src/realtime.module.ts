import { Module, type DynamicModule } from '@nestjs/common';

import { LiveUpdatesModule } from './modules/realtime/index.js';
import type { RealtimeConfig } from './platform/config/config.js';
import { CoreDb } from './platform/database/core-db.js';
import { LiveSubscriber } from './platform/events/live-subscriber.js';
import { HealthModule } from './platform/health/health.js';
import type { Logger } from './platform/logging/logger.js';
import { PlatformModule } from './platform/platform.module.js';

@Module({})
export class RealtimeModule {
  static register(config: RealtimeConfig, logger: Logger): DynamicModule {
    return {
      module: RealtimeModule,
      imports: [
        PlatformModule.register(config, logger),
        LiveUpdatesModule.register(config),
        HealthModule.register([CoreDb, LiveSubscriber], (db, subscriber) => ({
          database: () => db.ping(),
          'live-updates': () => subscriber.requireListening(),
        })),
      ],
    };
  }
}
