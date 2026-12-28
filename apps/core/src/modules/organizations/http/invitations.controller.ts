import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  createInvitationSchema,
  invitationListSchema,
  invitationPreviewSchema,
  invitationQuerySchema,
  invitationSchema,
  invitationTokenSchema,
  organizationSummarySchema,
  receivedInvitationListSchema,
  type InvitationQuery,
} from '@saas/contracts';
import { z } from 'zod';

import {
  CurrentAccess,
  CurrentUser,
  Public,
  Requires,
  SignedIn,
  type OrgAccess,
  type Principal,
} from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Invitations } from '../application/invitations.js';

const invitationParams = z.object({ orgId: z.uuid(), invitationId: z.uuid() });
const receivedParams = z.object({ invitationId: z.uuid() });

@ApiTags('Invitations')
@Controller('orgs/:orgId/invitations')
export class InvitationsController {
  constructor(private readonly invitations: Invitations) {}

  @Get()
  @Requires('member.invite')
  @Endpoint({ summary: 'List invitations, newest first', response: invitationListSchema })
  list(@CurrentAccess() access: OrgAccess, @Query({ schema: invitationQuerySchema }) query: InvitationQuery) {
    return this.invitations.list(access, query);
  }

  @Post()
  @Requires('member.invite')
  @Endpoint({
    summary: 'Invite someone by email, with a role whose permissions you hold',
    response: invitationSchema,
    status: 201,
  })
  create(
    @CurrentAccess() access: OrgAccess,
    @Body({ schema: createInvitationSchema }) body: z.infer<typeof createInvitationSchema>,
  ) {
    return this.invitations.create(access, body);
  }

  @Post(':invitationId/resend')
  @Requires('member.invite')
  @Endpoint({ summary: 'Send it again and extend it by 7 days', response: invitationSchema })
  resend(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: invitationParams }) { invitationId }: z.infer<typeof invitationParams>,
  ) {
    return this.invitations.resend(access, invitationId);
  }

  @Delete(':invitationId')
  @Requires('member.invite')
  @Endpoint({ summary: 'Revoke an invitation. Its link stops working', response: acceptedSchema })
  async revoke(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: invitationParams }) { invitationId }: z.infer<typeof invitationParams>,
  ) {
    await this.invitations.revoke(access, invitationId);
    return { status: 'accepted' } as const;
  }
}

/** The invited person's side. They hold a link but belong to no organization yet. */
@ApiTags('Invitations')
@Controller('invitations')
export class ReceivedInvitationsController {
  constructor(private readonly invitations: Invitations) {}

  @Post('preview')
  @Public()
  @Endpoint({ summary: 'See what a link from an email is for', response: invitationPreviewSchema })
  preview(@Body({ schema: invitationTokenSchema }) body: z.infer<typeof invitationTokenSchema>) {
    return this.invitations.preview(body.token);
  }

  @Post('accept')
  @SignedIn()
  @Endpoint({
    summary: 'Join the organization. You must be signed in with the invited address',
    response: organizationSummarySchema,
  })
  accept(
    @CurrentUser() principal: Principal,
    @Body({ schema: invitationTokenSchema }) body: z.infer<typeof invitationTokenSchema>,
  ) {
    return this.invitations.accept(principal, body.token);
  }
}

/** The same for someone who signed in without the link at hand, such as right after registering. */
@ApiTags('Invitations')
@SignedIn()
@Controller('me/invitations')
export class MyInvitationsController {
  constructor(private readonly invitations: Invitations) {}

  @Get()
  @Endpoint({ summary: 'Open invitations to your address', response: receivedInvitationListSchema })
  list(@CurrentUser() principal: Principal) {
    return this.invitations.listMine(principal);
  }

  @Post(':invitationId/accept')
  @Endpoint({
    summary: 'Join the organization that invited your address',
    response: organizationSummarySchema,
  })
  accept(
    @CurrentUser() principal: Principal,
    @Param({ schema: receivedParams }) { invitationId }: z.infer<typeof receivedParams>,
  ) {
    return this.invitations.acceptMine(principal, invitationId);
  }
}
