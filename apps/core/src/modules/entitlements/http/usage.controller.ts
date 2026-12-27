import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { usageSchema } from '@saas/contracts';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Entitlements } from '../application/entitlements.js';

@ApiTags('Usage')
@Controller('orgs/:orgId/usage')
export class UsageController {
  constructor(private readonly entitlements: Entitlements) {}

  @Get()
  @Requires('billing.read')
  @Endpoint({
    summary: 'The limits of this organization and how much of them is used',
    response: usageSchema,
  })
  usage(@CurrentAccess() access: OrgAccess) {
    return this.entitlements.usage(access);
  }
}
