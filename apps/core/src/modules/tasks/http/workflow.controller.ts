import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  deleteStatusQuerySchema,
  orderStatusesSchema,
  setStatusSchema,
  workflowSchema,
  workflowStatusSchema,
  type SetStatus,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Workflow } from '../application/workflow.js';

const accepted = { status: 'accepted' } as const;
const projectParams = z.object({ orgId: z.uuid(), projectId: z.uuid() });
const statusParams = projectParams.extend({ statusId: z.uuid() });
type ProjectParams = z.infer<typeof projectParams>;
type StatusParams = z.infer<typeof statusParams>;

@ApiTags('Workflow')
@Controller('orgs/:orgId/projects/:projectId')
export class WorkflowController {
  constructor(private readonly workflow: Workflow) {}

  @Get('statuses')
  @Requires('org.read')
  @Endpoint({ summary: 'List the statuses in board order', response: workflowSchema })
  list(@CurrentAccess() access: OrgAccess, @Param({ schema: projectParams }) { projectId }: ProjectParams) {
    return this.workflow.list(access, projectId);
  }

  @Post('statuses')
  @Requires('org.read')
  @Endpoint({ summary: 'Add a status at the end', response: workflowStatusSchema, status: 201 })
  create(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Body({ schema: setStatusSchema }) body: SetStatus,
  ) {
    return this.workflow.create(access, projectId, body);
  }

  @Put('status-order')
  @Requires('org.read')
  @Endpoint({ summary: 'Put the statuses in another order', response: workflowSchema })
  order(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Body({ schema: orderStatusesSchema }) { statusIds }: z.infer<typeof orderStatusesSchema>,
  ) {
    return this.workflow.order(access, projectId, statusIds);
  }

  @Put('statuses/:statusId')
  @Requires('org.read')
  @Endpoint({ summary: 'Replace name, category and limit', response: workflowStatusSchema })
  set(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: statusParams }) { projectId, statusId }: StatusParams,
    @Body({ schema: setStatusSchema }) body: SetStatus,
  ) {
    return this.workflow.set(access, projectId, statusId, body);
  }

  @Delete('statuses/:statusId')
  @Requires('org.read')
  @Endpoint({ summary: 'Delete a status and move its tasks to another', response: acceptedSchema })
  async remove(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: statusParams }) { projectId, statusId }: StatusParams,
    @Query({ schema: deleteStatusQuerySchema }) { moveTo }: z.infer<typeof deleteStatusQuerySchema>,
  ) {
    await this.workflow.remove(access, projectId, statusId, moveTo);
    return accepted;
  }
}
