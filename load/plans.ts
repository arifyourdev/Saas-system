import type { CoreDb, TenantTx } from '../apps/core/dist/platform/database/core-db.js';
import type { OrgAccess } from '../apps/core/dist/platform/http/access.js';
import { sql } from './environment.ts';

type Read = () => Promise<unknown>;
/** What this needs of the built application, `pnpm build`. */
interface Core {
  CoreDb: typeof CoreDb;
  Boards: new (db: CoreDb) => { read: (access: OrgAccess, id: string, query: object) => Promise<unknown> };
  Tasks: new (db: CoreDb) => {
    read: (access: OrgAccess, id: string) => Promise<unknown>;
    list: (access: OrgAccess, query: object) => Promise<unknown>;
  };
  readOrgAccess: (tx: TenantTx, orgId: string, userId: string) => Promise<OrgAccess | null>;
  readVisibleProjectIds: (tx: TenantTx, access: OrgAccess) => Promise<string[]>;
}
const modules = [
  'platform/database/core-db',
  'modules/tasks/application/board',
  'modules/tasks/application/tasks',
];

/**
 * Times the application's own queries in the largest and in a small organization, with a plan made for these values and
 * with one made for any values, as queries marked keepPlan have. Shows whether a kept plan is safe for everyone.
 */
export async function comparePlans(): Promise<void> {
  const parts = await Promise.all(
    [...modules, 'modules/access/index'].map(
      (name) => import(`../apps/core/dist/${name}.js`) as Promise<object>,
    ),
  );
  const core = Object.assign({}, ...parts) as Core;
  const places = JSON.parse(
    await sql(`
      with sizes as (select org_id, count(*) as n from core.tasks group by 1),
        chosen as ((select * from sizes order by n desc limit 1) union all (select * from sizes where n < 100 order by org_id limit 1))
      select json_agg(json_build_object('orgId', c.org_id, 'size', c.n, 'projectId', p.id, 'userId', p.user_id,
        'taskId', (select id from core.tasks t where t.org_id = c.org_id and t.project_id = p.id and deleted_at is null limit 1)))
      from chosen c cross join lateral (select p.id, pm.user_id from core.projects p
        join core.project_members pm on pm.org_id = p.org_id and pm.project_id = p.id
        where p.org_id = c.org_id and p.deleted_at is null order by p.id, pm.user_id desc limit 1) p`),
  ) as { orgId: string; size: number; projectId: string; userId: string; taskId: string }[];

  const table: Record<string, Record<string, number>> = {};
  for (const mode of ['fresh', 'kept']) {
    const setting = `-c plan_cache_mode=force_${mode === 'fresh' ? 'custom' : 'generic'}_plan`;
    // The password of local development, as in infra/compose/compose.yaml.
    const url = `postgres://app_core:local-core@127.0.0.1:54322/saas?options=${encodeURIComponent(setting)}`;
    const db = new core.CoreDb({ url, size: 1, logger: console as never });
    for (const { orgId, size, projectId, userId, taskId } of places) {
      const access = await db.tenant({ orgId, userId }, (tx) => core.readOrgAccess(tx, orgId, userId));
      if (!access) throw new Error('This person is not a member');
      const [boards, tasks] = [new core.Boards(db), new core.Tasks(db)];
      const reads: Record<string, Read> = {
        'who is it': () => db.tenant(access, (tx) => core.readOrgAccess(tx, orgId, userId)),
        'visible projects': () => db.tenant(access, (tx) => core.readVisibleProjectIds(tx, access)),
        'one task': () => tasks.read(access, taskId),
        board: () => boards.read(access, projectId, { limit: 50 }),
        'board of one person': () => boards.read(access, projectId, { limit: 50, assignee: 'me' }),
        'newest of a project': () =>
          tasks.list(access, { projectId, closed: false, sort: '-createdAt', limit: 50 }),
        'my tasks': () => tasks.list(access, { assignee: 'me', closed: false, sort: 'dueDate', limit: 25 }),
      };
      for (const [name, read] of Object.entries(reads)) {
        (table[`${name}, ${size} tasks`] ??= {})[`${mode} ms`] = await median(read);
      }
    }
    await db.onApplicationShutdown();
  }
  console.table(table);
}

async function median(read: Read): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const before = performance.now();
    await read();
    times.push(performance.now() - before);
  }
  return Math.round((times.sort((a, b) => a - b)[10] ?? 0) * 10) / 10;
}
