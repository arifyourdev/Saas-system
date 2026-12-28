import { applyDecorators, Body, Controller, HttpCode, Post, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { z } from 'zod';

import { CurrentRun, ForRun, type RunAccess } from '../../../platform/http/access.js';
import { Facts } from '../application/facts.js';
import { LookUp } from '../application/look-up.js';
import { Proposals } from '../application/proposals.js';
import type { ToolName } from '../domain/features.js';
import {
  suggestedPlanSchema,
  suggestedTasksSchema,
  suggestedUpdatesSchema,
  type SuggestedUpdates,
} from '../domain/suggestion.js';
import {
  getProjectInput,
  getTaskInput,
  knowledgeScopeInput,
  knowledgeSourcesInput,
  listProjectsInput,
  projectFactsInput,
  searchTasksInput,
  type ListProjects,
  type SearchTasks,
} from '../domain/tool-input.js';

/** One route for each tool, or two where the AI service does a part of the work. */
const Tool = (name: ToolName, path: string = name) =>
  applyDecorators(Post(path), HttpCode(200), ForRun(name));

/**
 * The only way for the assistant to reach projects and tasks. Whoever it works for could read and suggest the same
 * without it, and nothing here changes anything.
 */
@ApiExcludeController()
@Controller({ path: 'internal/ai/tools', version: VERSION_NEUTRAL })
export class ToolsController {
  constructor(
    private readonly lookUp: LookUp,
    private readonly facts: Facts,
    private readonly proposals: Proposals,
  ) {}

  @Tool('list_projects')
  listProjects(@CurrentRun() run: RunAccess, @Body({ schema: listProjectsInput }) input: ListProjects) {
    return this.lookUp.listProjects(run, input);
  }

  @Tool('get_project')
  getProject(
    @CurrentRun() run: RunAccess,
    @Body({ schema: getProjectInput }) { project }: z.infer<typeof getProjectInput>,
  ) {
    return this.lookUp.getProject(run, project);
  }

  @Tool('search_tasks')
  searchTasks(@CurrentRun() run: RunAccess, @Body({ schema: searchTasksInput }) input: SearchTasks) {
    return this.lookUp.searchTasks(run, input);
  }

  @Tool('get_task')
  getTask(
    @CurrentRun() run: RunAccess,
    @Body({ schema: getTaskInput }) { task }: z.infer<typeof getTaskInput>,
  ) {
    return this.lookUp.getTask(run, task);
  }

  @Tool('search_knowledge', 'search_knowledge/scope')
  knowledgeScope(
    @CurrentRun() run: RunAccess,
    @Body({ schema: knowledgeScopeInput }) { project }: z.infer<typeof knowledgeScopeInput>,
  ) {
    return this.lookUp.knowledgeScope(run, project);
  }

  @Tool('search_knowledge', 'search_knowledge/sources')
  knowledgeSources(
    @CurrentRun() run: RunAccess,
    @Body({ schema: knowledgeSourcesInput }) { sources }: z.infer<typeof knowledgeSourcesInput>,
  ) {
    return this.lookUp.knowledgeSources(run, sources);
  }

  @Tool('project_facts')
  projectFacts(
    @CurrentRun() run: RunAccess,
    @Body({ schema: projectFactsInput }) { days }: z.infer<typeof projectFactsInput>,
  ) {
    return this.facts.ofProject(run, days);
  }

  @Tool('my_facts')
  myFacts(@CurrentRun() run: RunAccess) {
    return this.facts.ofPerson(run);
  }

  @Tool('propose_tasks')
  proposeTasks(
    @CurrentRun() run: RunAccess,
    @Body({ schema: suggestedTasksSchema }) input: z.infer<typeof suggestedTasksSchema>,
  ) {
    return this.proposals.suggest(run, input);
  }

  @Tool('propose_plan')
  proposePlan(
    @CurrentRun() run: RunAccess,
    @Body({ schema: suggestedPlanSchema }) input: z.infer<typeof suggestedPlanSchema>,
  ) {
    return this.proposals.suggest(run, input);
  }

  @Tool('propose_updates')
  proposeUpdates(
    @CurrentRun() run: RunAccess,
    @Body({ schema: suggestedUpdatesSchema }) input: SuggestedUpdates,
  ) {
    return this.proposals.suggest(run, input);
  }
}
