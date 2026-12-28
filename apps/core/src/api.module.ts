import { Module, type DynamicModule } from '@nestjs/common';

import { AccessModule } from './modules/access/index.js';
import { AiGatewayModule } from './modules/ai-gateway/index.js';
import { AuditModule } from './modules/audit/index.js';
import { BillingModule } from './modules/billing/index.js';
import { CollaborationModule } from './modules/collaboration/index.js';
import { EntitlementsModule } from './modules/entitlements/index.js';
import { IdentityModule } from './modules/identity/index.js';
import { NotificationsModule } from './modules/notifications/index.js';
import { OrganizationsModule } from './modules/organizations/index.js';
import { ProjectsModule } from './modules/projects/index.js';
import { TasksModule } from './modules/tasks/index.js';
import { Cache } from './platform/cache/cache.js';
import type { ApiConfig } from './platform/config/config.js';
import { CoreDb } from './platform/database/core-db.js';
import { HealthModule } from './platform/health/health.js';
import { AccessGuard } from './platform/http/access.js';
import { IdempotencyInterceptor } from './platform/http/idempotency.js';
import { QuotaGuard, USER_REQUESTS_PER_MINUTE } from './platform/http/quota.js';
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
        AuditModule,
        BillingModule.register(config),
        EntitlementsModule,
        OrganizationsModule.register(config),
        ProjectsModule,
        TasksModule,
        CollaborationModule.register(config),
        NotificationsModule,
        AiGatewayModule.register(config),
      ],
      providers: [
        AccessGuard,
        QuotaGuard,
        IdempotencyInterceptor,
        { provide: USER_REQUESTS_PER_MINUTE, useValue: config.USER_RATE_LIMIT_PER_MINUTE },
      ],
    };
  }
}
