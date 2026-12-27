import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  labelListSchema,
  labelSchema,
  pageQuerySchema,
  setLabelSchema,
  type PageQuery,
  type SetLabel,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Labels } from '../application/labels.js';

const labelParams = z.object({ orgId: z.uuid(), labelId: z.uuid() });
type LabelParams = z.infer<typeof labelParams>;

@ApiTags('Labels')
@Controller('orgs/:orgId/labels')
export class LabelsController {
  constructor(private readonly labels: Labels) {}

  @Get()
  @Requires('org.read')
  @Endpoint({ summary: 'List labels by name', response: labelListSchema })
  list(@CurrentAccess() access: OrgAccess, @Query({ schema: pageQuerySchema }) page: PageQuery) {
    return this.labels.list(access, page);
  }

  @Post()
  @Requires('label.manage')
  @Endpoint({ summary: 'Create a label', response: labelSchema, status: 201 })
  create(@CurrentAccess() access: OrgAccess, @Body({ schema: setLabelSchema }) body: SetLabel) {
    return this.labels.create(access, body);
  }

  @Put(':labelId')
  @Requires('label.manage')
  @Endpoint({ summary: 'Replace name and color', response: labelSchema })
  set(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: labelParams }) { labelId }: LabelParams,
    @Body({ schema: setLabelSchema }) body: SetLabel,
  ) {
    return this.labels.set(access, labelId, body);
  }

  @Delete(':labelId')
  @Requires('label.manage')
  @Endpoint({ summary: 'Delete a label, also from every task', response: acceptedSchema })
  async remove(@CurrentAccess() access: OrgAccess, @Param({ schema: labelParams }) { labelId }: LabelParams) {
    await this.labels.remove(access, labelId);
    return { status: 'accepted' } as const;
  }
}
