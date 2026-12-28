import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  organizationSchema,
  updateAiSettingsSchema,
  updateOrganizationSchema,
  updateSecuritySchema,
} from '@saas/contracts';
import type { z } from 'zod';

import {
  CurrentAccess,
  CurrentUser,
  Requires,
  type OrgAccess,
  type Principal,
} from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IfMatch } from '../../../platform/http/if-match.js';
import { Settings } from '../application/settings.js';

/** One route for each permission, so that who may change what is visible here and in the permission matrix. */
@ApiTags('Organization')
@Controller('orgs/:orgId')
export class SettingsController {
  constructor(private readonly settings: Settings) {}

  @Get()
  @Requires('org.read')
  @Endpoint({ summary: 'Read the organization and its settings', response: organizationSchema })
  read(@CurrentAccess() access: OrgAccess) {
    return this.settings.read(access);
  }

  @Patch()
  @Requires('org.update')
  @Endpoint({
    summary: 'Change name and preferences. Send the version in If-Match',
    response: organizationSchema,
  })
  update(
    @CurrentAccess() access: OrgAccess,
    @CurrentUser() principal: Principal,
    @IfMatch() version: number,
    @Body({ schema: updateOrganizationSchema }) body: z.infer<typeof updateOrganizationSchema>,
  ) {
    return this.settings.update(access, principal, version, body);
  }

  @Patch('security')
  @Requires('security.manage')
  @Endpoint({
    summary: 'Change security settings. Send the version in If-Match',
    response: organizationSchema,
  })
  updateSecurity(
    @CurrentAccess() access: OrgAccess,
    @CurrentUser() principal: Principal,
    @IfMatch() version: number,
    @Body({ schema: updateSecuritySchema }) body: z.infer<typeof updateSecuritySchema>,
  ) {
    return this.settings.update(access, principal, version, body);
  }

  @Patch('ai')
  @Requires('ai.manage')
  @Endpoint({
    summary: 'Turn the assistant on or off, or limit what one person may use. Send the version in If-Match',
    response: organizationSchema,
  })
  updateAi(
    @CurrentAccess() access: OrgAccess,
    @CurrentUser() principal: Principal,
    @IfMatch() version: number,
    @Body({ schema: updateAiSettingsSchema }) body: z.infer<typeof updateAiSettingsSchema>,
  ) {
    return this.settings.update(access, principal, version, {
      aiEnabled: body.enabled,
      aiMemberCreditsPerMonth: body.memberCreditsPerMonth,
    });
  }
}
