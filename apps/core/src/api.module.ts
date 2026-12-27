import { Module, type DynamicModule } from '@nestjs/common';

import { AccessModule } from './modules/access/index.js';
import { BillingModule } from './modules/billing/index.js';
import { IdentityModule } from './modules/identity/index.js';
import { Cache } from './platform/cache/cache.js';
import type { ApiConfig } from './platform/config/config.js';
import { CoreDb } from './platform/database/core-db.js';
import { HealthModule } from './platform/health/health.js';
import { AccessGuard } from './platform/http/access.js';
import type { Logger } from './platform/logging/logger.js';
import { PlatformModule } from './platform/platform.module.js';

@Module({})
export class ApiModule {
  static register(config: ApiConfig, logger: Logger, cache: Cache): DynamicModule {
    return {
      module: ApiModule,
      imports: [
        PlatformModule.register(config, logger, [{ provide: Cache, useValue: cache }]),
        // The cache is left out on purpose: the API works without it, more slowly.
        HealthModule.register([CoreDb], (db) => ({ database: () => db.ping() })),
        IdentityModule.register(config),
        AccessModule,
        BillingModule,
      ],
      providers: [AccessGuard],
    };
  }
}
