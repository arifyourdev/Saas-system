import { Body, Controller, HttpCode, Param, Post, Put, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';

import { ForAiService } from '../../../platform/http/access.js';
import { RunGrants } from '../application/run-grants.js';
import { AiRequests } from '../application/requests.js';
import { runStateSchema, type RunState } from '../infrastructure/ai-service.js';

const runParams = z.object({ orgId: z.uuid(), runId: z.uuid() });
type RunParams = z.infer<typeof runParams>;

/** Between our own services. Not versioned, because both sides are released together. */
@ApiExcludeController()
@Controller({ path: 'internal/ai/orgs/:orgId/runs/:runId', version: VERSION_NEUTRAL })
export class RunsController {
  constructor(
    private readonly grants: RunGrants,
    private readonly requests: AiRequests,
  ) {}

  @Post('token')
  @ForAiService()
  @HttpCode(200)
  renew(@Param({ schema: runParams }) { orgId, runId }: RunParams) {
    return this.grants.renew(orgId, runId);
  }

  @Put('state')
  @ForAiService()
  async apply(
    @Param({ schema: runParams }) { orgId, runId }: RunParams,
    @Body({ schema: runStateSchema }) body: RunState,
  ) {
    await this.requests.apply(orgId, runId, body);
    return { status: 'accepted' };
  }
}
