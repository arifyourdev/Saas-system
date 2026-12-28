import { Module, type DynamicModule } from '@nestjs/common';

import type { ApiConfig, WorkerConfig } from '../../platform/config/config.js';
import { OrgAccessReader, RunAuthenticator } from '../../platform/http/access.js';
import { FileStorage } from '../../platform/storage/file-storage.js';
import { AccessModule } from '../access/index.js';
import { Facts } from './application/facts.js';
import { Indexing } from './application/indexing.js';
import { LookUp } from './application/look-up.js';
import { AiPreferences } from './application/preferences.js';
import { Proposals } from './application/proposals.js';
import { AiRequests } from './application/requests.js';
import { RunGrants } from './application/run-grants.js';
import { RunTokens } from './application/run-tokens.js';
import { AssistantController } from './http/assistant.controller.js';
import { RunsController } from './http/runs.controller.js';
import { ToolsController } from './http/tools.controller.js';
import { AiService } from './infrastructure/ai-service.js';
import { FollowRuns } from './worker/follow-runs.consumer.js';
import { IndexContent } from './worker/index-content.consumer.js';
import { RemindOfProposal } from './worker/remind-of-proposal.consumer.js';

/** The only part of the core that knows the AI service. */
@Module({})
export class AiGatewayModule {
  static register(config: ApiConfig): DynamicModule {
    return {
      module: AiGatewayModule,
      imports: [AccessModule],
      controllers: [AssistantController, RunsController, ToolsController],
      providers: [
        { provide: AiService, useFactory: () => new AiService(config) },
        {
          provide: RunTokens,
          inject: [OrgAccessReader],
          useFactory: (orgAccess: OrgAccessReader) => new RunTokens(config, orgAccess),
        },
        { provide: RunAuthenticator, useExisting: RunTokens },
        ...[AiRequests, AiPreferences, Facts, LookUp, Proposals, RunGrants],
      ],
      exports: [RunAuthenticator],
    };
  }
}

/** The worker side: the search index, and runs that wait or went quiet. */
@Module({})
export class AiGatewayWorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    const consumers = [FollowRuns, IndexContent, RemindOfProposal];
    return {
      module: AiGatewayWorkerModule,
      providers: [
        { provide: AiService, useFactory: () => new AiService(config) },
        { provide: FileStorage, useFactory: () => new FileStorage(config) },
        ...[AiRequests, Indexing, Proposals],
        ...consumers,
      ],
      exports: consumers,
    };
  }
}
