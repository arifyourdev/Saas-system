import { Module } from '@nestjs/common';

import { OrgQuota } from '../../platform/http/quota.js';
import { Entitlements } from './application/entitlements.js';
import { UsageController } from './http/usage.controller.js';

@Module({
  controllers: [UsageController],
  providers: [Entitlements, { provide: OrgQuota, useExisting: Entitlements }],
  exports: [Entitlements, OrgQuota],
})
export class EntitlementsModule {}
