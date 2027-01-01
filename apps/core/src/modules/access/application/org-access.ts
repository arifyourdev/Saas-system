import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { permissionSchema, type OrgPermission, type Permission } from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import { Cache } from '../../../platform/cache/cache.js';
import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { keepPlan } from '../../../platform/database/prepared.js';
import type { OrgAccess, OrgAccessReader } from '../../../platform/http/access.js';

const cacheSeconds = 60;
const cachedSchema = z.object({
  roleId: z.string(),
  roleName: z.string(),
  permissions: z.array(permissionSchema),
  requiresMfa: z.boolean(),
});

/** Reads what a member may do. Null for anyone who is not an active member of a live organization. */
export async function readOrgAccess(tx: TenantTx, orgId: string, userId: string): Promise<OrgAccess | null> {
  return (await readAccessOf(tx, orgId, [userId])).get(userId) ?? null;
}

/** The same for several people. Those who are not active members are left out. */
export async function readAccessOf(
  tx: TenantTx,
  orgId: string,
  userIds: readonly string[],
): Promise<Map<string, OrgAccess>> {
  const rows = await tx
    .selectFrom('organization_members as m')
    .modifyFront(keepPlan)
    .innerJoin('organizations as o', 'o.id', 'm.org_id')
    .innerJoin('roles as r', (join) =>
      join.onRef('r.org_id', '=', 'm.org_id').onRef('r.id', '=', 'm.role_id'),
    )
    .select((eb) => [
      'm.user_id',
      'r.id as role_id',
      'r.name as role_name',
      'o.require_mfa',
      eb
        .selectFrom('role_permissions as p')
        .select(sql<string[]>`coalesce(array_agg(p.permission_key), '{}')`.as('keys'))
        .whereRef('p.org_id', '=', 'r.org_id')
        .whereRef('p.role_id', '=', 'r.id')
        .as('permissions'),
    ])
    .where('m.org_id', '=', orgId)
    .where('m.user_id', '=', sql<string>`any(${userIds}::uuid[])`)
    .where('m.status', '=', 'active')
    .where('o.status', '=', 'active')
    .where('o.deleted_at', 'is', null)
    .execute();
  return new Map(
    rows.map((row) => [
      row.user_id,
      {
        orgId,
        userId: row.user_id,
        roleId: row.role_id,
        roleName: row.role_name,
        permissions: new Set(z.array(permissionSchema).parse(row.permissions ?? [])),
        requiresMfa: row.require_mfa,
      },
    ]),
  );
}

/** Everyone who may do this in the organization. Nobody once it is closed. */
export async function readHolders(tx: TenantTx, orgId: string, permission: OrgPermission): Promise<string[]> {
  const rows = await tx
    .selectFrom('organization_members as m')
    .innerJoin('organizations as o', 'o.id', 'm.org_id')
    .innerJoin('role_permissions as p', (join) =>
      join.onRef('p.org_id', '=', 'm.org_id').onRef('p.role_id', '=', 'm.role_id'),
    )
    .select('m.user_id')
    .where('m.org_id', '=', orgId)
    .where('m.status', '=', 'active')
    .where('p.permission_key', '=', permission)
    .where('o.status', '=', 'active')
    .where('o.deleted_at', 'is', null)
    .execute();
  return rows.map((row) => row.user_id);
}

/**
 * Permissions for every request, cached for a minute. Each organization has a random generation that is part
 * of its cache keys. Changing it makes all entries unreachable at once, including one that a slow request is
 * about to write from data read before the change.
 */
@Injectable()
export class CachedOrgAccess implements OrgAccessReader {
  constructor(
    private readonly db: CoreDb,
    private readonly cache: Cache,
  ) {}

  async find(orgId: string, userId: string): Promise<OrgAccess | null> {
    const generation = await this.generation(orgId);
    const key = `org:${orgId}:access:${generation}:${userId}`;
    const cached = generation && (await this.cache.get(key));
    if (cached) {
      const { permissions, ...role } = cachedSchema.parse(JSON.parse(cached));
      return { orgId, userId, ...role, permissions: new Set(permissions) };
    }
    const access = await this.db.tenant({ orgId, userId }, (tx) => readOrgAccess(tx, orgId, userId));
    // "Not a member" is not cached: it is rare, and joining must work at once.
    if (access && generation) {
      const { roleId, roleName, requiresMfa } = access;
      const value = {
        roleId,
        roleName,
        requiresMfa,
        permissions: [...access.permissions] satisfies Permission[],
      };
      await this.cache.set(key, JSON.stringify(value), cacheSeconds);
    }
    return access;
  }

  /** Call after committing any change to roles, members or security settings. */
  async changed(orgId: string): Promise<void> {
    await this.cache.set(generationKey(orgId), randomUUID(), cacheSeconds * 60);
  }

  private async generation(orgId: string): Promise<string | null> {
    const current = await this.cache.get(generationKey(orgId));
    if (current) return current;
    await this.cache.setIfAbsent(generationKey(orgId), randomUUID(), cacheSeconds * 60);
    return await this.cache.get(generationKey(orgId));
  }
}

const generationKey = (orgId: string): string => `org:${orgId}:access`;
