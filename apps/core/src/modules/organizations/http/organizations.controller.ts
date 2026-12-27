import { Body, Controller, Delete, Get, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  createOrganizationSchema,
  organizationListSchema,
  organizationSchema,
  pageQuerySchema,
  type PageQuery,
} from '@saas/contracts';
import type { z } from 'zod';

import {
  CurrentAccess,
  CurrentUser,
  Requires,
  RequiresFreshProof,
  SignedIn,
  type OrgAccess,
  type Principal,
} from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IdempotencyKey } from '../../../platform/http/idempotency-key.js';
import { Organizations } from '../application/organizations.js';

@ApiTags('Organization')
@Controller('orgs')
export class OrganizationsController {
  constructor(private readonly organizations: Organizations) {}

  @Get()
  @SignedIn()
  @Endpoint({ summary: 'Organizations you can open, by name', response: organizationListSchema })
  async list(@CurrentUser() principal: Principal, @Query({ schema: pageQuerySchema }) page: PageQuery) {
    const { rows, nextCursor } = await this.organizations.listMine(principal, page);
    return { data: rows, nextCursor };
  }

  @Post()
  @SignedIn()
  @Endpoint({
    summary: 'Create an organization and become its owner',
    response: organizationSchema,
    status: 201,
  })
  create(
    @CurrentUser() principal: Principal,
    @IdempotencyKey() retryKey: string | undefined,
    @Body({ schema: createOrganizationSchema }) body: z.infer<typeof createOrganizationSchema>,
  ) {
    return this.organizations.create(principal, body, retryKey);
  }

  @Delete(':orgId')
  @Requires('org.delete')
  @RequiresFreshProof()
  @Endpoint({
    summary: 'Close the organization. Its data is deleted for good after 30 days',
    response: acceptedSchema,
  })
  async close(@CurrentAccess() access: OrgAccess) {
    await this.organizations.close(access);
    return { status: 'accepted' } as const;
  }
}
