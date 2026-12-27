import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  createProjectSchema,
  pageQuerySchema,
  projectDetailSchema,
  projectListSchema,
  projectMemberListSchema,
  projectMemberSchema,
  projectQuerySchema,
  projectTeamListSchema,
  projectTeamSchema,
  setProjectRoleSchema,
  updateProjectSchema,
  type CreateProject,
  type PageQuery,
  type ProjectQuery,
  type UpdateProject,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IfMatch } from '../../../platform/http/if-match.js';
import { ProjectMembers } from '../application/project-members.js';
import { Projects } from '../application/projects.js';

const accepted = { status: 'accepted' } as const;
const projectParams = z.object({ orgId: z.uuid(), projectId: z.uuid() });
const memberParams = projectParams.extend({ userId: z.uuid() });
const teamParams = projectParams.extend({ teamId: z.uuid() });
type ProjectParams = z.infer<typeof projectParams>;
type MemberParams = z.infer<typeof memberParams>;
type TeamParams = z.infer<typeof teamParams>;
type SetRole = z.infer<typeof setProjectRoleSchema>;

/** `org.read` only opens the door. The use cases ask for the permission inside the project. */
@ApiTags('Projects')
@Controller('orgs/:orgId/projects')
export class ProjectsController {
  constructor(
    private readonly projects: Projects,
    private readonly members: ProjectMembers,
  ) {}

  @Get()
  @Requires('org.read')
  @Endpoint({ summary: 'List the projects you can see', response: projectListSchema })
  list(@CurrentAccess() access: OrgAccess, @Query({ schema: projectQuerySchema }) query: ProjectQuery) {
    return this.projects.list(access, query);
  }

  @Post()
  @Requires('project.create')
  @Endpoint({ summary: 'Create a project and manage it', response: projectDetailSchema, status: 201 })
  create(@CurrentAccess() access: OrgAccess, @Body({ schema: createProjectSchema }) body: CreateProject) {
    return this.projects.create(access, body);
  }

  @Get(':projectId')
  @Requires('org.read')
  @Endpoint({ summary: 'Read one project, with your permissions in it', response: projectDetailSchema })
  read(@CurrentAccess() access: OrgAccess, @Param({ schema: projectParams }) { projectId }: ProjectParams) {
    return this.projects.read(access, projectId);
  }

  @Patch(':projectId')
  @Requires('org.read')
  @Endpoint({
    summary: 'Change, archive or restore a project. Send the version in If-Match',
    response: projectDetailSchema,
  })
  update(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @IfMatch() version: number,
    @Body({ schema: updateProjectSchema }) body: UpdateProject,
  ) {
    return this.projects.update(access, projectId, version, body);
  }

  @Delete(':projectId')
  @Requires('org.read')
  @Endpoint({ summary: 'Delete a project with everything in it', response: acceptedSchema })
  async remove(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
  ) {
    await this.projects.remove(access, projectId);
    return accepted;
  }

  @Get(':projectId/members')
  @Requires('org.read')
  @Endpoint({ summary: 'List who has a role of their own, by name', response: projectMemberListSchema })
  listMembers(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
  ) {
    return this.members.list(access, projectId, page);
  }

  @Put(':projectId/members/:userId')
  @Requires('org.read')
  @Endpoint({ summary: 'Add someone, or change their role', response: projectMemberSchema })
  setMember(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: memberParams }) { projectId, userId }: MemberParams,
    @Body({ schema: setProjectRoleSchema }) { roleId }: SetRole,
  ) {
    return this.members.set(access, projectId, userId, roleId);
  }

  @Delete(':projectId/members/:userId')
  @Requires('org.read')
  @Endpoint({ summary: 'Take someone out, or leave', response: acceptedSchema })
  async removeMember(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: memberParams }) { projectId, userId }: MemberParams,
  ) {
    await this.members.remove(access, projectId, userId);
    return accepted;
  }

  @Get(':projectId/teams')
  @Requires('org.read')
  @Endpoint({ summary: 'List the teams that have a role, by name', response: projectTeamListSchema })
  listTeams(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
  ) {
    return this.members.listTeams(access, projectId, page);
  }

  @Put(':projectId/teams/:teamId')
  @Requires('org.read')
  @Endpoint({ summary: 'Give a whole team a role', response: projectTeamSchema })
  setTeam(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: teamParams }) { projectId, teamId }: TeamParams,
    @Body({ schema: setProjectRoleSchema }) { roleId }: SetRole,
  ) {
    return this.members.setTeam(access, projectId, teamId, roleId);
  }

  @Delete(':projectId/teams/:teamId')
  @Requires('org.read')
  @Endpoint({ summary: 'Take away the role of a team', response: acceptedSchema })
  async removeTeam(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: teamParams }) { projectId, teamId }: TeamParams,
  ) {
    await this.members.removeTeam(access, projectId, teamId);
    return accepted;
  }
}
