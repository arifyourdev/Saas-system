import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  createMilestoneSchema,
  milestoneListSchema,
  milestoneSchema,
  pageQuerySchema,
  updateMilestoneSchema,
  type CreateMilestone,
  type PageQuery,
  type UpdateMilestone,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IfMatch } from '../../../platform/http/if-match.js';
import { Milestones } from '../application/milestones.js';

const projectParams = z.object({ orgId: z.uuid(), projectId: z.uuid() });
const milestoneParams = projectParams.extend({ milestoneId: z.uuid() });
type ProjectParams = z.infer<typeof projectParams>;
type MilestoneParams = z.infer<typeof milestoneParams>;

@ApiTags('Milestones')
@Controller('orgs/:orgId/projects/:projectId/milestones')
export class MilestonesController {
  constructor(private readonly milestones: Milestones) {}

  @Get()
  @Requires('org.read')
  @Endpoint({ summary: 'List milestones, the next one due first', response: milestoneListSchema })
  list(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
  ) {
    return this.milestones.list(access, projectId, page);
  }

  @Post()
  @Requires('org.read')
  @Endpoint({ summary: 'Create a milestone', response: milestoneSchema, status: 201 })
  create(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Body({ schema: createMilestoneSchema }) body: CreateMilestone,
  ) {
    return this.milestones.create(access, projectId, body);
  }

  @Patch(':milestoneId')
  @Requires('org.read')
  @Endpoint({
    summary: 'Change, complete or reopen a milestone. Send the version in If-Match',
    response: milestoneSchema,
  })
  update(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: milestoneParams }) { projectId, milestoneId }: MilestoneParams,
    @IfMatch() version: number,
    @Body({ schema: updateMilestoneSchema }) body: UpdateMilestone,
  ) {
    return this.milestones.update(access, projectId, milestoneId, version, body);
  }

  @Delete(':milestoneId')
  @Requires('org.read')
  @Endpoint({ summary: 'Delete a milestone. Its tasks stay', response: acceptedSchema })
  async remove(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: milestoneParams }) { projectId, milestoneId }: MilestoneParams,
  ) {
    await this.milestones.remove(access, projectId, milestoneId);
    return { status: 'accepted' } as const;
  }
}
