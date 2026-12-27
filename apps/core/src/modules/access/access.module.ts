import { Module } from '@nestjs/common';

import { OrgAccessReader } from '../../platform/http/access.js';
import { CachedOrgAccess } from './application/org-access.js';
import { Roles } from './application/roles.js';
import { AccessController } from './http/access.controller.js';

@Module({
  controllers: [AccessController],
  providers: [Roles, CachedOrgAccess, { provide: OrgAccessReader, useExisting: CachedOrgAccess }],
  exports: [OrgAccessReader, CachedOrgAccess],
})
export class AccessModule {}
