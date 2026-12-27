import { Body, Controller, Delete, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  memberListSchema,
  memberQuerySchema,
  memberSchema,
  updateMemberSchema,
  type MemberQuery,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IfMatch } from '../../../platform/http/if-match.js';
import { Members } from '../application/members.js';

const accepted = { status: 'accepted' } as const;
const memberParams = z.object({ orgId: z.uuid(), userId: z.uuid() });

@ApiTags('Members')
@Controller('orgs/:orgId')
export class MembersController {
  constructor(private readonly members: Members) {}

  @Get('members')
  @Requires('org.read')
  @Endpoint({ summary: 'List members. Filter by status, role or text', response: memberListSchema })
  list(@CurrentAccess() access: OrgAccess, @Query({ schema: memberQuerySchema }) query: MemberQuery) {
    return this.members.list(access, query);
  }

  @Get('members/:userId')
  @Requires('org.read')
  @Endpoint({ summary: 'Read one member', response: memberSchema })
  read(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: memberParams }) { userId }: z.infer<typeof memberParams>,
  ) {
    return this.members.read(access, userId);
  }

  @Patch('members/:userId')
  @Requires('member.update')
  @Endpoint({ summary: 'Suspend or restore a member. Send the version in If-Match', response: memberSchema })
  update(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: memberParams }) { userId }: z.infer<typeof memberParams>,
    @IfMatch() version: number,
    @Body({ schema: updateMemberSchema }) body: z.infer<typeof updateMemberSchema>,
  ) {
    return this.members.setStatus(access, userId, version, body.status);
  }

  @Delete('members/:userId')
  @Requires('member.remove')
  @Endpoint({ summary: 'Remove a member. Their work stays, their access ends', response: acceptedSchema })
  async remove(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: memberParams }) { userId }: z.infer<typeof memberParams>,
  ) {
    await this.members.remove(access, userId);
    return accepted;
  }

  @Delete('me')
  @Requires('org.read')
  @Endpoint({ summary: 'Leave the organization', response: acceptedSchema })
  async leave(@CurrentAccess() access: OrgAccess) {
    await this.members.leave(access);
    return accepted;
  }
}
