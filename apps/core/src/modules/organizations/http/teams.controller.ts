import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  createTeamSchema,
  pageQuerySchema,
  setTeamMemberSchema,
  teamListSchema,
  teamMemberListSchema,
  teamMemberSchema,
  teamQuerySchema,
  teamSchema,
  updateTeamSchema,
  type PageQuery,
  type TeamQuery,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IfMatch } from '../../../platform/http/if-match.js';
import { Teams } from '../application/teams.js';

const accepted = { status: 'accepted' } as const;
const teamParams = z.object({ orgId: z.uuid(), teamId: z.uuid() });
const memberParams = teamParams.extend({ userId: z.uuid() });

@ApiTags('Teams')
@Controller('orgs/:orgId/teams')
export class TeamsController {
  constructor(private readonly teams: Teams) {}

  @Get()
  @Requires('org.read')
  @Endpoint({ summary: 'List teams by name. Filter by text or member', response: teamListSchema })
  list(@CurrentAccess() access: OrgAccess, @Query({ schema: teamQuerySchema }) query: TeamQuery) {
    return this.teams.list(access, query);
  }

  @Post()
  @Requires('team.manage')
  @Endpoint({ summary: 'Create a team', response: teamSchema, status: 201 })
  create(
    @CurrentAccess() access: OrgAccess,
    @Body({ schema: createTeamSchema }) body: z.infer<typeof createTeamSchema>,
  ) {
    return this.teams.create(access, body);
  }

  @Get(':teamId')
  @Requires('org.read')
  @Endpoint({ summary: 'Read one team', response: teamSchema })
  read(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: teamParams }) { teamId }: z.infer<typeof teamParams>,
  ) {
    return this.teams.read(access, teamId);
  }

  @Patch(':teamId')
  @Requires('team.manage')
  @Endpoint({ summary: 'Change name or description. Send the version in If-Match', response: teamSchema })
  update(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: teamParams }) { teamId }: z.infer<typeof teamParams>,
    @IfMatch() version: number,
    @Body({ schema: updateTeamSchema }) body: z.infer<typeof updateTeamSchema>,
  ) {
    return this.teams.update(access, teamId, version, body);
  }

  @Delete(':teamId')
  @Requires('team.manage')
  @Endpoint({ summary: 'Delete a team, and the project access it gave', response: acceptedSchema })
  async remove(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: teamParams }) { teamId }: z.infer<typeof teamParams>,
  ) {
    await this.teams.remove(access, teamId);
    return accepted;
  }

  @Get(':teamId/members')
  @Requires('org.read')
  @Endpoint({ summary: 'List the members of a team by name', response: teamMemberListSchema })
  listMembers(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: teamParams }) { teamId }: z.infer<typeof teamParams>,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
  ) {
    return this.teams.listMembers(access, teamId, page);
  }

  @Put(':teamId/members/:userId')
  @Requires('team.manage')
  @Endpoint({ summary: 'Add a member, or change whether they lead', response: teamMemberSchema })
  setMember(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: memberParams }) { teamId, userId }: z.infer<typeof memberParams>,
    @Body({ schema: setTeamMemberSchema }) body: z.infer<typeof setTeamMemberSchema>,
  ) {
    return this.teams.setMember(access, teamId, userId, body.isLead);
  }

  @Delete(':teamId/members/:userId')
  @Requires('team.manage')
  @Endpoint({ summary: 'Take someone out of a team', response: acceptedSchema })
  async removeMember(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: memberParams }) { teamId, userId }: z.infer<typeof memberParams>,
  ) {
    await this.teams.removeMember(access, teamId, userId);
    return accepted;
  }
}
