import { permissionSchema, type Role } from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import type { TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';

export async function readRole(tx: TenantTx, orgId: string, roleId: string): Promise<Role> {
  const [role] = await readRoles(tx, orgId, roleId);
  if (!role) throw new AppError('not_found');
  return role;
}

export async function readRoles(tx: TenantTx, orgId: string, only?: string): Promise<Role[]> {
  let query = tx
    .selectFrom('roles as r')
    .select((eb) => [
      'r.id',
      'r.scope',
      'r.name',
      'r.description',
      'r.system_key',
      'r.version',
      eb
        .selectFrom('role_permissions as p')
        .select(
          sql<string[]>`coalesce(array_agg(p.permission_key order by p.permission_key), '{}')`.as('keys'),
        )
        .whereRef('p.org_id', '=', 'r.org_id')
        .whereRef('p.role_id', '=', 'r.id')
        .as('permissions'),
    ])
    .where('r.org_id', '=', orgId);
  if (only) query = query.where('r.id', '=', only);
  const rows = await query.orderBy('r.scope').orderBy('r.id').execute();
  return rows.map((row) => ({
    id: row.id,
    scope: row.scope === 'org' ? 'org' : 'project',
    name: row.name,
    description: row.description,
    builtIn: row.system_key !== null,
    permissions: z.array(permissionSchema).parse(row.permissions ?? []),
    version: row.version,
  }));
}
