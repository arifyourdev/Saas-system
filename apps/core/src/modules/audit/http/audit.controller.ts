import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { auditEntryListSchema, auditQuerySchema, type AuditQuery } from '@saas/contracts';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { CanWait } from '../../../platform/http/pressure.js';
import { AuditLog } from '../application/audit-log.js';

@ApiTags('Audit log')
@Controller('orgs/:orgId/audit-log')
export class AuditController {
  constructor(private readonly auditLog: AuditLog) {}

  @CanWait()
  @Get()
  @Requires('audit.read')
  @Endpoint({
    summary: 'Who changed members, roles, settings and projects, the newest first',
    response: auditEntryListSchema,
  })
  list(@CurrentAccess() access: OrgAccess, @Query({ schema: auditQuerySchema }) query: AuditQuery) {
    return this.auditLog.list(access, query);
  }
}
