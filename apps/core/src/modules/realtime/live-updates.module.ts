import { Module, type DynamicModule } from '@nestjs/common';

import type { RealtimeConfig } from '../../platform/config/config.js';
import { LiveSubscriber } from '../../platform/events/live-subscriber.js';
import { LOGGER, type Logger } from '../../platform/logging/logger.js';
import { connectListeningRedis, connectRedis } from '../../platform/queue/redis.js';
import { RemoteAccessTokens } from '../identity/index.js';
import { AccessKeeper } from './application/access-keeper.js';
import { Connections } from './application/connections.js';
import { HintSender } from './application/hint-sender.js';
import { LiveUpdates } from './application/live-updates.js';
import { PresenceTracker } from './application/presence-tracker.js';
import { LiveGateway } from './ws/live.gateway.js';

/** Everything the realtime process does. */
@Module({})
export class LiveUpdatesModule {
  static register(config: RealtimeConfig): DynamicModule {
    return {
      module: LiveUpdatesModule,
      global: true, // so that the health check can ask the subscriber
      providers: [
        {
          provide: RemoteAccessTokens,
          useValue: new RemoteAccessTokens({ keysUrl: config.AUTH_KEYS_URL, issuer: config.API_URL }),
        },
        {
          provide: LiveSubscriber,
          inject: [LOGGER],
          useFactory: (logger: Logger) =>
            new LiveSubscriber(connectListeningRedis(config.REDIS_CACHE_URL, logger), logger),
        },
        {
          provide: PresenceTracker,
          inject: [Connections, LOGGER],
          useFactory: (connections: Connections, logger: Logger) =>
            new PresenceTracker(connectRedis(config.REDIS_CACHE_URL, logger), connections, logger),
        },
        Connections,
        AccessKeeper,
        HintSender,
        LiveUpdates,
        LiveGateway,
      ],
      exports: [LiveSubscriber],
    };
  }
}
