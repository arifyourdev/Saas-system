import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Run {
  status: string;
  costMicros: number;
  errorCode: string | null;
}
export interface FakeSource {
  type: string;
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  text: string;
  /** How often it was written. */
  writes: number;
}

/**
 * Stands in for the AI service in tests of the core. It remembers what it is told and thinks nothing. Under /test it
 * answers what a test wants to know. The real service has tests of its own, and the browser tests use it.
 */
export class FakeAi {
  readonly #runs = new Map<string, Run & { created: Record<string, unknown> }>();
  readonly #sources = new Map<string, FakeSource>();
  readonly #preferences = new Map<string, { id: string; content: string; createdAt: string }>();
  readonly #decisions: Record<string, unknown>[] = [];
  /** Organizations whose requests fail, with the status and seconds to wait. */
  readonly #broken = new Map<string, { status: number; wait?: number }>();
  #server: Server | undefined;

  constructor(private readonly secret: string) {}

  async start(): Promise<string> {
    this.#server = createServer((request, response) => {
      void read(request).then((body) => {
        const { status, answer, wait } = this.answer(request, body);
        response.writeHead(status, {
          'content-type': 'application/json',
          ...(wait && { 'retry-after': String(wait) }),
        });
        response.end(status === 204 ? undefined : JSON.stringify(answer));
      });
    });
    await new Promise<void>((resolve) => this.#server?.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.#server?.close();
    this.#server?.closeAllConnections();
  }

  private answer(
    request: IncomingMessage,
    body: Buffer,
  ): { status: number; answer?: unknown; wait?: number } {
    const url = new URL(request.url ?? '', 'http://fake');
    const json = (): any => JSON.parse(body.toString() || '{}');
    const ok = (answer: unknown) => ({ status: 200, answer });
    const gone = { status: 404, answer: { detail: 'Not found' } };
    const [root, ...path] = url.pathname.split('/').filter(Boolean);
    const org = path[1] ?? '';
    if (root === 'test') {
      if (path[0] === 'broken') this.#broken.set(org, json());
      if (path[0] === 'forget') this.#runs.delete(org);
      if (path[0] === 'run') this.#runs.set(org, { ...this.#runs.get(org), ...json() });
      return ok({
        runs: Object.fromEntries(this.#runs),
        sources: [...this.#sources].filter(([key]) => key.startsWith(org)).map(([, source]) => source),
        decisions: this.#decisions,
      });
    }
    if (request.headers.authorization !== `Bearer ${this.secret}`) return { status: 401, answer: {} };
    const broken = this.#broken.get(org);
    if (broken?.status) {
      return {
        status: broken.status,
        answer: { detail: 'Broken' },
        ...(broken.wait && { wait: broken.wait }),
      };
    }

    const [, , kind, id = '', what, item = ''] = path;
    const method = request.method ?? '';
    const state = ({ status, costMicros, errorCode }: Run) => ok({ status, costMicros, errorCode });
    if (kind === 'runs') {
      const run = this.#runs.get(id);
      if (method === 'PUT') {
        const made = run ?? { status: 'queued', costMicros: 0, errorCode: null, created: json() };
        this.#runs.set(id, made);
        return state(made);
      }
      if (!run) return gone;
      if (what === 'cancel') Object.assign(run, { status: 'cancelled' });
      if (what === 'decisions') {
        const decision = json() as { maxCostMicros: number | null };
        this.#decisions.push({ runId: id, ...decision });
        Object.assign(run, { status: decision.maxCostMicros ? 'queued' : 'succeeded' });
      }
      return state(run);
    }
    if (kind === 'users') {
      const own = [...this.#runs].filter(([, { created }]) => created['userId'] === id);
      const conversations = new Map(
        own.map(([, { created }]) => [created['conversationId'] as string, created]),
      );
      const describe = (conversation: string) => ({
        id: conversation,
        title: 'A conversation',
        projectId: conversations.get(conversation)?.['projectId'] ?? null,
        createdAt: '2026-12-28T10:00:00Z',
        updatedAt: '2026-12-28T10:00:00Z',
      });
      if (!item) return ok({ data: [...conversations.keys()].map(describe), nextCursor: null });
      if (!conversations.has(item)) return gone;
      if (method === 'DELETE') {
        for (const [run, { created }] of own) if (created['conversationId'] === item) this.#runs.delete(run);
        return { status: 204 };
      }
      const runs = own
        .filter(([, { created }]) => created['conversationId'] === item)
        .map(([runId, { created, ...run }]) => ({
          ...{ id: runId, feature: created['feature'], projectId: created['projectId'], ...run },
          ...{ question: '', steps: [], draft: '', answer: null, finishedAt: null },
          createdAt: '2026-12-28T10:00:00Z',
        }));
      return ok({ ...describe(item), runs });
    }
    if (kind === 'preferences') {
      const key = `${org}/${id || crypto.randomUUID()}`;
      if (method === 'GET') {
        return ok({ data: [...this.#preferences].filter(([k]) => k.startsWith(org)).map(([, v]) => v) });
      }
      if (method !== 'POST' && !this.#preferences.has(key)) return gone;
      if (method === 'DELETE') {
        this.#preferences.delete(key);
        return { status: 204 };
      }
      const [, preferenceId = ''] = key.split('/');
      const { content } = json() as { content: string };
      const preference = { id: preferenceId, content, createdAt: '2026-12-28T10:00:00Z' };
      this.#preferences.set(key, preference);
      return ok(preference);
    }

    const remove = (matches: (source: FakeSource) => boolean) => {
      for (const [key, source] of this.#sources) {
        if (key.startsWith(org) && matches(source)) this.#sources.delete(key);
      }
      return { status: 204 };
    };
    if (kind === 'projects') return remove((source) => source.projectId === id);
    if (method === 'DELETE') {
      return remove(
        (source) => !what || (source.type === id && source.id === what) || source.parentId === what,
      );
    }
    const isFile = kind === 'files';
    const source = isFile
      ? { type: 'attachment', id, text: body.toString(), ...Object.fromEntries(url.searchParams) }
      : { type: id, id: what, ...json() };
    const key = `${org}/${source.type}/${source.id}`;
    const writes = (this.#sources.get(key)?.writes ?? 0) + 1;
    this.#sources.set(key, { parentId: null, ...source, writes } as FakeSource);
    return { status: 204 };
  }
}

async function read(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
