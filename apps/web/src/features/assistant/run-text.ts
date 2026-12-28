import type { AiFeature, AiRun, RunError } from '@saas/contracts';

/** Whether something still happens without the person doing anything. */
export const isActive = ({ status }: Pick<AiRun, 'status'>): boolean =>
  status === 'queued' || status === 'running';

export const featureNames: Record<AiFeature, string> = {
  chat: 'Questions',
  search: 'Search',
  task_generation: 'Tasks from a text',
  planning: 'Plan a project',
  prioritization: 'Set priorities',
  delay_analysis: 'Find delays',
  progress_report: 'Progress report',
  summary: 'Summarize a meeting',
  next_actions: 'What to do next',
};

/** What each tool does, while it does it and afterwards. */
const tools: Record<string, [doing: string, done: string]> = {
  list_projects: ['Looking at your projects', 'looked at your projects'],
  get_project: ['Reading the project', 'read about the project'],
  search_tasks: ['Looking through the tasks', 'looked through tasks'],
  get_task: ['Reading a task', 'read a task'],
  search_knowledge: ['Searching in tasks, comments and files', 'searched in tasks, comments and files'],
  project_facts: ['Collecting the figures', 'collected the figures'],
  my_facts: ['Collecting your tasks', 'collected your tasks'],
  propose_tasks: ['Preparing suggestions', 'prepared suggestions'],
  propose_plan: ['Preparing a plan', 'prepared a plan'],
  propose_updates: ['Preparing suggestions', 'prepared suggestions'],
};

/** What it is doing right now. */
export function describeProgress({
  status,
  steps,
  draft,
}: Pick<AiRun, 'status' | 'steps' | 'draft'>): string {
  if (status === 'queued' && steps.length === 0) return 'Waiting to start';
  if (draft !== '') return 'Writing';
  // A finished answer of the model without words means that it asked for something.
  return steps.at(-1)?.tool === null ? 'Looking things up' : 'Thinking';
}

/** What an answer rests on, in one line. Empty if it looked nothing up. */
export function describeSteps(steps: AiRun['steps']): string {
  const done = steps.flatMap(({ tool, outcome }) => {
    if (tool === null || outcome !== 'ok') return [];
    return [tools[tool]?.[1] ?? 'did something that this page does not know yet'];
  });
  const line = [...new Set(done)].join(', ');
  return line === '' ? '' : `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
}

const errors: Record<RunError, string> = {
  limit_reached: 'This needed more steps or credits than one request may use. Try to ask for less at once.',
  timed_out: 'This took too long and was stopped. It used no credits.',
  refused: 'The model declined to answer this.',
  invalid_answer:
    'The answer did not pass our checks, so it is not shown. It used no credits, and you can try again.',
  unavailable: 'The assistant was out of reach. This used no credits. Try again in a few minutes.',
  access_lost: 'You can no longer open what this is about, or use the assistant here.',
  conversation_full: 'This conversation is too long to go on. Start a new one.',
  internal: 'Something went wrong on our side. This used no credits, and you can try again.',
};
/** A newer server can have reasons that this page does not know. */
export const describeRunError = (error: string): string =>
  (errors as Partial<Record<string, string>>)[error] ?? errors.internal;
/** Asking the same again has a chance. */
export const canTryAgain = (error: RunError | null): boolean =>
  error === null || !['access_lost', 'conversation_full', 'refused'].includes(error);
