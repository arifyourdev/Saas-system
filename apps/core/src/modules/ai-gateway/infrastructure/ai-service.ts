import type { OnApplicationShutdown } from '@nestjs/common';
import { context, propagation } from '@opentelemetry/api';
import {
  aiFeatures,
  aiPreferenceSchema,
  aiSourceSchema,
  conversationSchema,
  runErrors,
  runStatuses,
  type AiFeature,
} from '@saas/contracts';
import { z } from 'zod';

import type { AssistantConfig } from '../../../platform/config/config.js';
import { AppError } from '../../../platform/errors/app-error.js';

/** Longer than any answer takes that a person waits for. Indexing a file is the exception. */
const timeoutMs = 10_000;
const indexTimeoutMs = 60_000;

/** How a run is going, as the AI service tells it. */
export const runStateSchema = z.object({
  status: z.enum(runStatuses),
  costMicros: z.number().int().min(0),
  errorCode: z.enum(runErrors).nullable(),
});
export type RunState = z.infer<typeof runStateSchema>;

const runSchema = runStateSchema.extend({
  id: z.uuid(),
  feature: z.enum(aiFeatures),
  projectId: z.uuid().nullable(),
  question: z.string(),
  steps: z.array(
    z.object({ tool: z.string().nullable(), outcome: z.enum(['ok', 'denied', 'invalid', 'error']) }),
  ),
  draft: z.string(),
  answer: z.object({ text: z.string(), sources: z.array(aiSourceSchema) }).nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
const conversationsSchema = z.object({
  data: z.array(conversationSchema),
  nextCursor: z.string().nullable(),
});
const conversationWithRuns = conversationSchema.extend({ runs: z.array(runSchema) });

export interface NewRun {
  userId: string;
  conversationId: string;
  /** Whether the conversation begins with this run. */
  isNew: boolean;
  projectId: string | null;
  feature: AiFeature;
  input: { text?: string; days?: number };
  maxCostMicros: number;
}

export interface Source {
  type: 'project' | 'task' | 'comment' | 'attachment';
  id: string;
  projectId: string;
  /** The task that a comment or file belongs to. Goes away together with it. */
  parentId: string | null;
  title: string;
}

/**
 * The AI service, which has the conversations and does the thinking. It is ours, but what it returns was partly
 * written by a model, so everything is checked on arrival.
 */
export class AiService implements OnApplicationShutdown {
  readonly #closing = new AbortController();

  constructor(private readonly config: AssistantConfig) {}

  get available(): boolean {
    return this.config.AI_URL !== undefined;
  }

  createRun(orgId: string, runId: string, run: NewRun): Promise<RunState> {
    return this.call('PUT', `orgs/${orgId}/runs/${runId}`, runStateSchema, { body: run });
  }

  readRun(orgId: string, runId: string): Promise<RunState> {
    return this.call('GET', `orgs/${orgId}/runs/${runId}`, runStateSchema);
  }

  cancelRun(orgId: string, runId: string): Promise<RunState> {
    return this.call('POST', `orgs/${orgId}/runs/${runId}/cancel`, runStateSchema);
  }

  /**
   * `text` is what the model reads about it. `maxCostMicros` is what the run may cost in total if it goes on, and null
   * if it cannot.
   */
  tellDecision(
    orgId: string,
    runId: string,
    decision: { proposalId: string; status: string; text: string; maxCostMicros: number | null },
  ): Promise<RunState> {
    return this.call('POST', `orgs/${orgId}/runs/${runId}/decisions`, runStateSchema, { body: decision });
  }

  listConversations(orgId: string, userId: string, page: { cursor?: string | undefined; limit: number }) {
    const query = new URLSearchParams({ limit: String(page.limit) });
    if (page.cursor) query.set('cursor', page.cursor);
    return this.call(
      'GET',
      `orgs/${orgId}/users/${userId}/conversations?${query.toString()}`,
      conversationsSchema,
    );
  }

  readConversation(orgId: string, userId: string, id: string) {
    return this.call('GET', `orgs/${orgId}/users/${userId}/conversations/${id}`, conversationWithRuns);
  }

  async deleteConversation(orgId: string, userId: string, id: string): Promise<void> {
    await this.call('DELETE', `orgs/${orgId}/users/${userId}/conversations/${id}`, z.unknown());
  }

  listPreferences(orgId: string) {
    return this.call('GET', `orgs/${orgId}/preferences`, z.object({ data: z.array(aiPreferenceSchema) }));
  }

  addPreference(orgId: string, userId: string, content: string) {
    return this.call('POST', `orgs/${orgId}/preferences`, aiPreferenceSchema, { body: { userId, content } });
  }

  setPreference(orgId: string, id: string, content: string) {
    return this.call('PUT', `orgs/${orgId}/preferences/${id}`, aiPreferenceSchema, { body: { content } });
  }

  async deletePreference(orgId: string, id: string): Promise<void> {
    await this.call('DELETE', `orgs/${orgId}/preferences/${id}`, z.unknown());
  }

  /** Makes this text findable, in place of what was there for the same source. */
  async indexText(orgId: string, source: Source, version: number, text: string): Promise<void> {
    const { type, id, ...rest } = source;
    const body = { ...rest, version, text };
    await this.call('PUT', `orgs/${orgId}/sources/${type}/${id}`, z.unknown(), { body, ms: indexTimeoutMs });
  }

  async indexFile(orgId: string, source: Source, fileName: string, content: Uint8Array): Promise<void> {
    const query = new URLSearchParams({ projectId: source.projectId, title: source.title, fileName });
    if (source.parentId) query.set('parentId', source.parentId);
    const path = `orgs/${orgId}/files/${source.id}?${query.toString()}`;
    await this.call('PUT', path, z.unknown(), { body: content, ms: indexTimeoutMs });
  }

  /** With everything that belongs to it. */
  async forgetSource(orgId: string, type: Source['type'], id: string): Promise<void> {
    await this.call('DELETE', `orgs/${orgId}/sources/${type}/${id}`, z.unknown());
  }

  async forgetProject(orgId: string, projectId: string): Promise<void> {
    await this.call('DELETE', `orgs/${orgId}/projects/${projectId}`, z.unknown());
  }

  async forgetOrganization(orgId: string): Promise<void> {
    await this.call('DELETE', `orgs/${orgId}/sources`, z.unknown());
  }

  onApplicationShutdown(): void {
    this.#closing.abort();
  }

  private async call<T extends z.ZodType>(
    method: string,
    path: string,
    schema: T,
    { body, ms = timeoutMs }: { body?: object; ms?: number } = {},
  ): Promise<z.infer<T>> {
    const { AI_URL: url, AI_SERVICE_SECRETS: [secret] = [] } = this.config;
    if (!url || !secret) throw new AppError('unavailable', 'This installation has no assistant');
    const isFile = body instanceof Uint8Array;
    const headers: Record<string, string> = { authorization: `Bearer ${secret}` };
    if (body) headers['content-type'] = isFile ? 'application/octet-stream' : 'application/json';
    propagation.inject(context.active(), headers);
    const response = await fetch(`${url}/v1/${path}`, {
      method,
      headers,
      ...(body && { body: isFile ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
      signal: AbortSignal.any([this.#closing.signal, AbortSignal.timeout(ms)]),
    }).catch((cause: unknown) => {
      throw outOfReach(cause);
    });
    if (!response.ok) throw await refusal(response);
    if (response.status === 204) return undefined as z.infer<T>;
    return schema.parse(await response.json());
  }
}

function outOfReach(cause: unknown): AppError {
  const error = new AppError(
    'unavailable',
    'The assistant is not available right now. Try again in a minute',
  );
  error.cause = cause;
  return error;
}

const refusalSchema = z.object({ detail: z.string() });

async function refusal(response: Response): Promise<AppError> {
  const detail = refusalSchema.safeParse(await response.json().catch(() => null)).data?.detail;
  if (response.status === 404) return new AppError('not_found');
  if (response.status === 400) return new AppError('validation_failed', detail);
  if (response.status === 409) return new AppError('rule_violated', detail);
  // The embedding model has a limit too. The worker waits as long as it is told to.
  const wait = Number(response.headers.get('retry-after')) || undefined;
  if (response.status === 429 || (response.status === 503 && wait)) {
    return new AppError('unavailable', undefined, undefined, wait ?? 5);
  }
  return outOfReach(new Error(`The AI service answered ${response.status}: ${detail ?? ''}`));
}
