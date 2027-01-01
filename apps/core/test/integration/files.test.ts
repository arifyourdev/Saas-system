import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';

import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Attachment, TaskDetail, Upload } from '@saas/contracts';
import { beforeAll, describe, expect, test, vi } from 'vitest';

import { FileDeletion, FileScan } from '../../src/modules/collaboration/index.js';
import { loadWorkerConfig } from '../../src/platform/config/config.js';
import type { DomainEvent } from '../../src/platform/events/event.js';
import { Maintenance } from '../../src/platform/maintenance/maintenance.js';
import { FileStorage } from '../../src/platform/storage/file-storage.js';
import { MalwareScanner } from '../../src/platform/storage/malware-scanner.js';
import {
  addMember,
  admin,
  baseEnv,
  count,
  createOrgWithRoles,
  joinProject,
  openCoreDb,
  setLimit,
  startApi,
  startWorker,
  urls,
  type Browser,
  type Org,
} from './support.js';

/** The harmless file that every scanner reports as a virus. Split, so that a scanner leaves this one alone. */
const testVirus = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');

let app: NestFastifyApplication;
let worker: NestFastifyApplication;
let org: Org;
let base: string;
let projectId: string;
let owner: Awaited<ReturnType<typeof addMember>>;
const db = openCoreDb();
const storage = new FileStorage(loadWorkerConfig(baseEnv));
const s3 = new S3Client({
  region: 'us-east-1',
  endpoint: urls.storage,
  forcePathStyle: true,
  credentials: { accessKeyId: 'local-files', secretAccessKey: 'local-files' },
});
/** Which buckets still hold the file. */
const kept = async (id: string, orgId = org.id): Promise<string[]> => {
  const found: string[] = [];
  for (const Bucket of ['saas-uploads', 'saas-files']) {
    const { KeyCount } = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: `org/${orgId}/${id}` }));
    if (KeyCount) found.push(Bucket);
  }
  return found;
};

beforeAll(async () => {
  [app, worker] = await Promise.all([startApi(), startWorker()]);
  org = await createOrgWithRoles();
  base = `/v1/orgs/${org.id}`;
  await setLimit(org.id, 'seats', null);
  owner = await addMember(app, org, 'owner');
  projectId = (await owner.b.post(`${base}/projects`, { name: 'Files' })).body.id;
});

const newTask = async (): Promise<string> =>
  ((await owner.b.post(`${base}/projects/${projectId}/tasks`, { title: 'T' })).body as TaskDetail).id;
const announce = (taskId: string, sizeBytes: number, fileName = 'notes.txt', b = owner.b) =>
  b.post(`${base}/tasks/${taskId}/attachments`, { fileName, sizeBytes, contentType: 'text/plain' });
async function post(
  { upload }: Upload,
  content: string | Buffer,
  change: Record<string, string> = {},
): Promise<number> {
  const form = new FormData();
  for (const [name, value] of Object.entries({ ...upload.fields, ...change })) form.append(name, value);
  form.append('file', new Blob([new Uint8Array(Buffer.from(content))]));
  return (await fetch(upload.url, { method: 'POST', body: form })).status;
}
const complete = (taskId: string, id: string, b = owner.b) =>
  b.post(`${base}/tasks/${taskId}/attachments/${id}/complete`);
async function upload(taskId: string, content: string | Buffer, name?: string, b?: Browser): Promise<string> {
  const announced = (await announce(taskId, Buffer.byteLength(content), name, b)).body as Upload;
  expect(await post(announced, content)).toBe(204);
  expect((await complete(taskId, announced.attachment.id, b)).status).toBe(200);
  return announced.attachment.id;
}
const statusOf = async (id: string) =>
  (
    await admin.query<{ scan_status: string; sha256: Buffer | null; gone: boolean }>(
      'SELECT scan_status, sha256, object_purged_at IS NOT NULL AS gone FROM core.attachments WHERE id = $1',
      [id],
    )
  ).rows[0];
const scanned = (id: string, status: string) =>
  vi.waitFor(async () => {
    expect((await statusOf(id))?.scan_status).toBe(status);
  }, 15_000);
const download = (taskId: string, id: string, b = owner.b) =>
  b.get(`${base}/tasks/${taskId}/attachments/${id}/download`);

const event = (type: string, aggregateId: string, payload = {}): DomainEvent => ({
  ...{ id: randomUUID(), type, orgId: org.id, aggregateId, aggregateVersion: null, payload },
  ...{ traceContext: null, occurredAt: new Date().toISOString() },
});

describe('a file', () => {
  test('goes from the browser to storage, is scanned, and comes back unchanged', async () => {
    const taskId = await newTask();
    const content = randomBytes(3_000_000);
    const id = await upload(taskId, content, 'Bericht "Übersicht".bin');
    await scanned(id, 'clean');
    // Saying again that it is there does no harm.
    expect((await complete(taskId, id)).body).toMatchObject({ id, scanStatus: 'clean' });
    const answer = await download(taskId, id);
    expect(answer.status).toBe(200);
    const file = await fetch(answer.body.url as string);
    expect(Buffer.from(await file.arrayBuffer()).equals(content)).toBe(true);
    // Never shown inside the browser, whatever it claims to be.
    expect(file.headers.get('content-type')).toBe('application/octet-stream');
    expect(file.headers.get('content-disposition')).toMatch(/^attachment; .*UTF-8''Bericht%20%22%C3%9C/);
    expect((await statusOf(id))?.sha256).toEqual(createHash('sha256').update(content).digest());
    await vi.waitFor(async () => {
      expect(await kept(id)).toEqual(['saas-files']);
    }, 5_000);
    const unsigned = (answer.body.url as string).split('?')[0] ?? '';
    expect((await fetch(unsigned)).status).toBe(403);
    const history = await owner.b.get(`${base}/tasks/${taskId}/activity`);
    expect(history.body.data[0]).toMatchObject({
      action: 'attachment.added',
      changes: { fileName: 'Bericht "Übersicht".bin' },
    });
  });

  test('with a virus is refused and deleted', async () => {
    const taskId = await newTask();
    const id = await upload(taskId, testVirus);
    await scanned(id, 'infected');
    expect((await download(taskId, id)).body).toMatchObject({
      status: 422,
      detail: 'This file was not accepted',
    });
    await vi.waitFor(async () => {
      expect((await statusOf(id))?.gone).toBe(true);
    }, 15_000);
    expect(await kept(id)).toEqual([]);
    const { body } = await owner.b.get(`${base}/tasks/${taskId}/attachments`);
    expect((body.data as Attachment[]).map((file) => file.scanStatus)).toEqual(['infected']);
    expect(await count(`core.audit_logs WHERE action = 'attachment.infected' AND target_id = $1`, [id])).toBe(
      1,
    );
  });

  test('cannot be downloaded before it is scanned', async () => {
    const taskId = await newTask();
    const { attachment } = (await announce(taskId, 5)).body as Upload;
    expect((await download(taskId, attachment.id)).body.detail).toBe('This file is still being checked');
    expect((await complete(taskId, attachment.id)).body).toMatchObject({
      status: 422,
      detail: 'The file has not arrived. Upload it first',
    });
  });

  test('cannot be larger than announced, or land anywhere else', async () => {
    const announced = (await announce(await newTask(), 5)).body as Upload;
    expect(await post(announced, '123456')).toBe(400);
    expect(await post(announced, '1234')).toBe(400);
    expect(await post(announced, '12345', { key: `org/${randomUUID()}/${randomUUID()}` })).toBe(403);
    expect(await post(announced, '12345', { 'Content-Type': 'text/html' })).toBe(403);
    expect(await post(announced, '12345')).toBe(204);
    const taskId = await newTask();
    expect((await announce(taskId, 100 * 1024 * 1024 + 1)).status).toBe(400);
    expect((await announce(taskId, 5, 'setup.exe')).status).toBe(400);
  });

  test('replaced while it is scanned is not published', async () => {
    const taskId = await newTask();
    const announced = (await announce(taskId, testVirus.length)).body as Upload;
    const { id } = announced.attachment;
    expect(await post(announced, 'x'.repeat(testVirus.length))).toBe(204);
    const real = new MalwareScanner(urls.scanner);
    const slow = {
      scan: async (file: AsyncIterable<Uint8Array>) => {
        const found = await real.scan(file);
        expect(await post(announced, testVirus)).toBe(204);
        return found;
      },
    } as MalwareScanner;
    await expect(new FileScan(db, storage, slow).deliver(event('file.uploaded', id))).rejects.toThrow();
    expect((await statusOf(id))?.scan_status).toBe('pending');
    expect(await kept(id)).toEqual(['saas-uploads']);
    // The next attempt looks at what is there now.
    await new FileScan(db, storage, real).deliver(event('file.uploaded', id));
    expect((await statusOf(id))?.scan_status).toBe('infected');
    expect(await kept(id)).toEqual([]);
  });

  test('deleted while it is scanned leaves nothing behind', async () => {
    const taskId = await newTask();
    const announced = (await announce(taskId, 5)).body as Upload;
    const { id } = announced.attachment;
    await post(announced, 'hello');
    const slow = {
      scan: async () => {
        await owner.b.send('DELETE', `${base}/tasks/${taskId}/attachments/${id}`);
        await vi.waitFor(async () => {
          expect((await statusOf(id))?.gone).toBe(true);
        }, 15_000);
        await post(announced, 'hello'); // the address still works for some minutes
        return null;
      },
    } as unknown as MalwareScanner;
    await new FileScan(db, storage, slow).deliver(event('file.uploaded', id));
    expect(await kept(id)).toEqual([]);
    expect(await count(`core.outbox_events WHERE type = 'file.ready' AND aggregate_id = $1`, [id])).toBe(0);
    // Also when the attempt before this one stopped right after publishing the file.
    await post(announced, 'hello');
    await storage.acceptUpload(
      `org/${org.id}/${id}`,
      (await storage.findUpload(`org/${org.id}/${id}`))?.etag ?? '',
    );
    expect(await kept(id)).toEqual(['saas-uploads', 'saas-files']);
    await new FileScan(db, storage, slow).deliver(event('file.uploaded', id));
    expect(await kept(id)).toEqual([]);
  });
});

test('a file whose scan was late, not lost, is kept', async () => {
  const id = await upload(await newTask(), 'late');
  await scanned(id, 'clean');
  await new FileDeletion(db, storage).deliver(event('file.deletion_due', id, { unfinished: true }));
  expect((await statusOf(id))?.gone).toBe(false);
  expect(await kept(id)).toContain('saas-files');
});

test('only its uploader completes an upload, and a moderator can also delete it', async () => {
  const taskId = await newTask();
  const [writer, other, lead] = await Promise.all(
    (['developer', 'developer', 'team_lead'] as const).map(async (role) => {
      const person = await addMember(app, org, 'member');
      await joinProject(org, projectId, person.userId, role);
      return person;
    }),
  );
  if (!writer || !other || !lead) throw new Error('not reached');
  const announced = (await announce(taskId, 5, 'a.txt', writer.b)).body as Upload;
  await post(announced, 'hello');
  expect((await complete(taskId, announced.attachment.id, other.b)).status).toBe(403);
  const [one, two] = [await upload(taskId, 'one', 'a', writer.b), await upload(taskId, 'two', 'b', writer.b)];
  await Promise.all([scanned(one, 'clean'), scanned(two, 'clean')]);
  const remove = (id: string, b: Browser) => b.send('DELETE', `${base}/tasks/${taskId}/attachments/${id}`);
  expect((await remove(one, other.b)).status).toBe(403);
  expect((await remove(one, writer.b)).status).toBe(200);
  expect((await remove(two, lead.b)).status).toBe(200);
  await vi.waitFor(async () => {
    expect([await kept(one), await kept(two)]).toEqual([[], []]);
  }, 15_000);
  expect((await download(taskId, one)).status).toBe(404);
  // Not through another task.
  expect((await remove(announced.attachment.id, owner.b)).status).toBe(200);
  const elsewhere = await newTask();
  const third = await upload(taskId, 'three');
  await scanned(third, 'clean');
  expect((await download(elsewhere, third)).status).toBe(404);
});

test('files count towards the plan from the moment they are announced until they are gone', async () => {
  const own = await createOrgWithRoles();
  await setLimit(own.id, 'storage_bytes', 100);
  const { b } = await addMember(app, own, 'owner');
  const path = `/v1/orgs/${own.id}`;
  const { id: project } = (await b.post(`${path}/projects`, { name: 'P' })).body as { id: string };
  const { id: task } = (await b.post(`${path}/projects/${project}/tasks`, { title: 'T' })).body as {
    id: string;
  };
  const attach = () => b.post(`${path}/tasks/${task}/attachments`, { fileName: 'a', sizeBytes: 40 });
  const answers = await Promise.all([attach(), attach(), attach(), attach()]);
  expect(answers.map((answer) => answer.status).sort()).toEqual([201, 201, 403, 403]);
  const used = async () => (await b.get(`${path}/usage`)).body.used.storageBytes as number;
  expect(await used()).toBe(80);
  const made = answers.find((answer) => answer.status === 201)?.body as Upload;
  await b.send('DELETE', `${path}/tasks/${task}/attachments/${made.attachment.id}`);
  await vi.waitFor(async () => {
    expect(await used()).toBe(40);
  }, 15_000);
  expect((await attach()).status).toBe(201);
});

test('the hourly job clears what was never finished, and everything of a closed organization', async () => {
  const run = (task: string) => worker.get(Maintenance, { strict: false }).run(task);
  const taskId = await newTask();
  const abandoned = ((await announce(taskId, 5)).body as Upload).attachment.id;
  const fresh = ((await announce(taskId, 5)).body as Upload).attachment.id;
  await admin.query(`UPDATE core.attachments SET created_at = now() - interval '25 hours' WHERE id = $1`, [
    abandoned,
  ]);

  const closed = await createOrgWithRoles();
  const boss = await addMember(app, closed, 'owner');
  const path = `/v1/orgs/${closed.id}`;
  const { id: project } = (await boss.b.post(`${path}/projects`, { name: 'P' })).body as { id: string };
  const made = (await boss.b.post(`${path}/projects/${project}/tasks`, { title: 'T' })).body as TaskDetail;
  const file = (
    await boss.b.post(`${path}/tasks/${made.id}/attachments`, { fileName: 'a.txt', sizeBytes: 5 })
  ).body as Upload;
  await post(file, 'hello');
  await boss.b.post(`${path}/tasks/${made.id}/attachments/${file.attachment.id}/complete`);
  await scanned(file.attachment.id, 'clean');
  await admin.query(`UPDATE core.organizations SET deleted_at = now() - interval '31 days' WHERE id = $1`, [
    closed.id,
  ]);

  await run('purge-closed-organizations');
  expect(await count('core.organizations WHERE id = $1', [closed.id])).toBe(1); // it still has a file
  await run('delete-files');
  await vi.waitFor(async () => {
    expect(await statusOf(abandoned)).toMatchObject({ scan_status: 'failed', gone: true });
    // Another test file clears closed organizations too, and can be the one that removes the row.
    expect((await statusOf(file.attachment.id))?.gone ?? true).toBe(true);
  }, 15_000);
  expect(await kept(file.attachment.id, closed.id)).toEqual([]);
  expect((await statusOf(fresh))?.scan_status).toBe('pending');
  await run('purge-closed-organizations');
  expect(await count('core.organizations WHERE id = $1', [closed.id])).toBe(0);
});

describe('the scanner', () => {
  const scan = async (url: string, content = 'hello') =>
    new MalwareScanner(url).scan(
      (async function* () {
        yield await Promise.resolve(Buffer.from(content));
      })(),
    );

  test('tells clean from infected', async () => {
    expect(await scan(urls.scanner)).toBeNull();
    expect(await scan(urls.scanner, testVirus)).toMatch(/eicar/i);
    expect(await scan(urls.scanner, '')).toBeNull();
  });

  test.each(['', 'stream: OK, probably\0', 'INSTREAM size limit exceeded. ERROR\0', 'UNKNOWN COMMAND\0'])(
    'does not take %j for clean',
    async (answer) => {
      const server = createServer((socket) => {
        socket.on('error', () => undefined);
        socket.once('data', () => socket.end(answer));
      }).listen(0, '127.0.0.1');
      await vi.waitUntil(() => server.listening);
      const { port } = server.address() as { port: number };
      await expect(scan(`tcp://127.0.0.1:${port}`)).rejects.toThrow();
      server.close();
    },
  );

  test('being down is an error, not an answer', async () => {
    await expect(scan('tcp://127.0.0.1:1')).rejects.toThrow();
  });
});
