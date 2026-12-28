import type { AiFeature, ProjectPermission } from '@saas/contracts';

/** Everything the assistant can ask the core for. Nothing here deletes, invites, pays or exports. */
export const toolNames = [
  'list_projects',
  'get_project',
  'search_tasks',
  'get_task',
  'search_knowledge',
  'project_facts',
  'my_facts',
  'propose_tasks',
  'propose_plan',
  'propose_updates',
] as const;
export type ToolName = (typeof toolNames)[number];

interface Rules {
  /**
   * The least that must be left for it to be worth starting, and the most it may use. One credit is one cent of
   * model cost.
   */
  credits: { min: number; max: number };
  tools: readonly ToolName[];
  /** What the person must be allowed to do in the project it is about. */
  needs: ProjectPermission;
}

const look = ['list_projects', 'get_project', 'search_tasks', 'get_task', 'search_knowledge'] as const;

export const features: Record<AiFeature, Rules> = {
  chat: {
    credits: { min: 5, max: 50 },
    tools: [...look, 'propose_tasks', 'propose_plan', 'propose_updates'],
    needs: 'project.read',
  },
  search: { credits: { min: 5, max: 25 }, tools: look, needs: 'project.read' },
  task_generation: {
    credits: { min: 10, max: 100 },
    tools: [...look, 'propose_tasks'],
    needs: 'task.create',
  },
  planning: { credits: { min: 15, max: 150 }, tools: [...look, 'propose_plan'], needs: 'task.create' },
  prioritization: {
    credits: { min: 5, max: 40 },
    tools: ['project_facts', 'propose_updates'],
    needs: 'task.update',
  },
  delay_analysis: { credits: { min: 5, max: 40 }, tools: ['project_facts'], needs: 'project.read' },
  progress_report: { credits: { min: 5, max: 40 }, tools: ['project_facts'], needs: 'project.read' },
  summary: { credits: { min: 5, max: 50 }, tools: [], needs: 'project.read' },
  next_actions: { credits: { min: 5, max: 25 }, tools: ['my_facts'], needs: 'project.read' },
};

export const microsPerCredit = 10_000;
/** Every cent that was begun. */
export const creditsFor = (costMicros: number): number => Math.ceil(costMicros / microsPerCredit);

/** Nobody pays for what went wrong on our side. */
const freeOfCharge: readonly string[] = ['unavailable', 'internal', 'invalid_answer', 'timed_out'];
export const chargedFor = (costMicros: number, errorCode: string | null): number =>
  errorCode !== null && freeOfCharge.includes(errorCode) ? 0 : creditsFor(costMicros);
