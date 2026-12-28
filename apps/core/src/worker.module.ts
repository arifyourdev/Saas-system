import { Module, type DynamicModule } from '@nestjs/common';

import {
  AiGatewayWorkerModule,
  FollowRuns,
  IndexContent,
  RemindOfProposal,
} from './modules/ai-gateway/index.js';
import { BillingWorkerModule, KeepBillingInStep } from './modules/billing/index.js';
import { CollaborationWorkerModule, FileDeletion, FileScan } from './modules/collaboration/index.js';
import { EntitlementsWorkerModule, WarnAboutUsage } from './modules/entitlements/index.js';
import { CleanUpIdentity, EmailConsumer, IdentityWorkerModule } from './modules/identity/index.js';
import { NotificationEmail, NotificationsWorkerModule, Notify } from './modules/notifications/index.js';
import { InvitationEmail, OrganizationsWorkerModule } from './modules/organizations/index.js';
import { ProjectsWorkerModule, ReleaseLead } from './modules/projects/index.js';
import { liveEventTypes } from './modules/realtime/index.js';
import { ReleaseWork, TasksWorkerModule } from './modules/tasks/index.js';
import type { WorkerConfig } from './platform/config/config.js';
import { CoreDb } from './platform/database/core-db.js';
import { EventQueues } from './platform/events/event-queues.js';
import { EventsModule } from './platform/events/events.module.js';
import { HealthModule } from './platform/health/health.js';
import type { Logger } from './platform/logging/logger.js';
import { PlatformModule } from './platform/platform.module.js';

/** Everything that reacts to events or runs on a schedule is listed here. */
@Module({})
export class WorkerModule {
  static register(config: WorkerConfig, logger: Logger): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        PlatformModule.register(config, logger),
        EventsModule.register(config, {
          modules: [
            IdentityWorkerModule.register(config),
            OrganizationsWorkerModule.register(config),
            ProjectsWorkerModule,
            TasksWorkerModule,
            CollaborationWorkerModule.register(config),
            NotificationsWorkerModule.register(config),
            BillingWorkerModule.register(config),
            EntitlementsWorkerModule,
            AiGatewayWorkerModule.register(config),
          ],
          consumers: [
            ...[EmailConsumer, InvitationEmail, NotificationEmail],
            ...[Notify, ReleaseLead, ReleaseWork, FileScan, FileDeletion],
            ...[KeepBillingInStep, WarnAboutUsage],
            ...[IndexContent, FollowRuns, RemindOfProposal],
          ],
          tasks: [CleanUpIdentity],
          live: liveEventTypes,
        }),
        HealthModule.register([CoreDb, EventQueues], (db, queues) => ({
          database: () => db.ping(),
          queue: () => queues.ping(),
        })),
      ],
    };
  }
}
