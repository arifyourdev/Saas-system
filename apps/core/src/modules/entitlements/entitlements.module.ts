import { Module } from '@nestjs/common';

import { OrgQuota } from '../../platform/http/quota.js';
import { Entitlements } from './application/entitlements.js';
import { UsageController } from './http/usage.controller.js';
import { WarnAboutUsage } from './worker/warn-about-usage.consumer.js';

@Module({
  controllers: [UsageController],
  providers: [Entitlements, { provide: OrgQuota, useExisting: Entitlements }],
  exports: [Entitlements, OrgQuota],
})
export class EntitlementsModule {}

/** The worker side: warnings before a limit is reached. */
@Module({ providers: [WarnAboutUsage], exports: [WarnAboutUsage] })
export class EntitlementsWorkerModule {}
