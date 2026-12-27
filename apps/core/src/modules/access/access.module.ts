import { Module } from '@nestjs/common';

import { OrgAccessReader } from '../../platform/http/access.js';
import { AccessChanges } from './application/access-changes.js';
import { CachedOrgAccess } from './application/org-access.js';
import { Roles } from './application/roles.js';
import { AccessController } from './http/access.controller.js';

@Module({
  controllers: [AccessController],
  providers: [
    Roles,
    AccessChanges,
    CachedOrgAccess,
    { provide: OrgAccessReader, useExisting: CachedOrgAccess },
  ],
  exports: [OrgAccessReader, CachedOrgAccess, AccessChanges],
})
export class AccessModule {}
