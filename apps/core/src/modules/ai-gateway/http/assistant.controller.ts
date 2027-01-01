import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  acceptProposalSchema,
  aiPreferenceListSchema,
  aiPreferenceSchema,
  aiUsageSchema,
  assistantSchema,
  conversationDetailSchema,
  conversationListSchema,
  pageQuerySchema,
  proposalSchema,
  setAiPreferenceSchema,
  startedRunSchema,
  startRunSchema,
  type AcceptProposal,
  type PageQuery,
  type SetAiPreference,
  type StartRun,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { CanWait } from '../../../platform/http/pressure.js';
import { AiPreferences } from '../application/preferences.js';
import { Proposals } from '../application/proposals.js';
import { AiRequests } from '../application/requests.js';

const itemParams = z.object({ orgId: z.uuid(), id: z.uuid() });
type ItemParams = z.infer<typeof itemParams>;

@ApiTags('Assistant')
@Controller('orgs/:orgId/ai')
export class AssistantController {
  constructor(
    private readonly requests: AiRequests,
    private readonly proposals: Proposals,
    private readonly preferences: AiPreferences,
  ) {}

  @Get()
  @Requires('ai.use')
  @Endpoint({ summary: 'Whether you can use the assistant, and the credits left', response: assistantSchema })
  overview(@CurrentAccess() access: OrgAccess) {
    return this.requests.overview(access);
  }

  @CanWait()
  @Post('runs')
  @Requires('ai.use')
  @Endpoint({
    summary: 'Ask the assistant for something. The answer appears in the conversation',
    response: startedRunSchema,
    status: 202,
  })
  start(@CurrentAccess() access: OrgAccess, @Body({ schema: startRunSchema }) body: StartRun) {
    return this.requests.start(access, body);
  }

  @Post('runs/:id/cancel')
  @Requires('ai.use')
  @Endpoint({ summary: 'Stop one of your requests', response: acceptedSchema, status: 202 })
  async cancel(@CurrentAccess() access: OrgAccess, @Param({ schema: itemParams }) { id }: ItemParams) {
    await this.requests.cancel(access, id);
    return { status: 'accepted' } as const;
  }

  @CanWait()
  @Get('conversations')
  @Requires('ai.use')
  @Endpoint({
    summary: 'List your conversations, the last used first',
    response: conversationListSchema,
  })
  listConversations(@CurrentAccess() access: OrgAccess, @Query({ schema: pageQuerySchema }) page: PageQuery) {
    return this.requests.listConversations(access, page);
  }

  @Get('conversations/:id')
  @Requires('ai.use')
  @Endpoint({ summary: 'Read one of your conversations', response: conversationDetailSchema })
  readConversation(@CurrentAccess() access: OrgAccess, @Param({ schema: itemParams }) { id }: ItemParams) {
    return this.requests.readConversation(access, id);
  }

  @Delete('conversations/:id')
  @Requires('ai.use')
  @Endpoint({ summary: 'Delete one of your conversations', response: acceptedSchema })
  async deleteConversation(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: itemParams }) { id }: ItemParams,
  ) {
    await this.requests.deleteConversation(access, id);
    return { status: 'accepted' } as const;
  }

  @Get('proposals/:id')
  @Requires('ai.use')
  @Endpoint({ summary: 'Read changes that the assistant suggests to you', response: proposalSchema })
  readProposal(@CurrentAccess() access: OrgAccess, @Param({ schema: itemParams }) { id }: ItemParams) {
    return this.proposals.read(access, id);
  }

  @Post('proposals/:id/accept')
  @Requires('ai.use')
  @Endpoint({
    summary: 'Make the suggested changes, or an edited selection of them. All are made or none',
    response: proposalSchema,
  })
  accept(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: itemParams }) { id }: ItemParams,
    @Body({ schema: acceptProposalSchema }) body: AcceptProposal,
  ) {
    return this.proposals.accept(access, id, body);
  }

  @Post('proposals/:id/reject')
  @Requires('ai.use')
  @Endpoint({ summary: 'Turn the suggested changes down', response: proposalSchema })
  reject(@CurrentAccess() access: OrgAccess, @Param({ schema: itemParams }) { id }: ItemParams) {
    return this.proposals.reject(access, id);
  }

  @CanWait()
  @Get('usage')
  @Requires('ai.manage')
  @Endpoint({ summary: 'Credits used this month, by person and by purpose', response: aiUsageSchema })
  usage(@CurrentAccess() access: OrgAccess) {
    return this.requests.usage(access);
  }

  @Get('preferences')
  @Requires('ai.use')
  @Endpoint({
    summary: 'List the notes that the assistant reads before every answer',
    response: aiPreferenceListSchema,
  })
  listPreferences(@CurrentAccess() access: OrgAccess) {
    return this.preferences.list(access);
  }

  @Post('preferences')
  @Requires('ai.manage')
  @Endpoint({ summary: 'Add a note for the assistant', response: aiPreferenceSchema, status: 201 })
  addPreference(
    @CurrentAccess() access: OrgAccess,
    @Body({ schema: setAiPreferenceSchema }) body: SetAiPreference,
  ) {
    return this.preferences.add(access, body);
  }

  @Put('preferences/:id')
  @Requires('ai.manage')
  @Endpoint({ summary: 'Change a note for the assistant', response: aiPreferenceSchema })
  setPreference(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: itemParams }) { id }: ItemParams,
    @Body({ schema: setAiPreferenceSchema }) body: SetAiPreference,
  ) {
    return this.preferences.set(access, id, body);
  }

  @Delete('preferences/:id')
  @Requires('ai.manage')
  @Endpoint({ summary: 'Remove a note for the assistant', response: acceptedSchema })
  async removePreference(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: itemParams }) { id }: ItemParams,
  ) {
    await this.preferences.remove(access, id);
    return { status: 'accepted' } as const;
  }
}
