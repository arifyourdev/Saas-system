import { Injectable } from '@nestjs/common';
import { projectPermissions, type OrgPermission, type Permission, type Role } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { isConstraint } from '../../../platform/errors/problem.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { CachedOrgAccess, readOrgAccess } from './org-access.js';
import { readRole } from './role-queries.js';

/** The one way to change who may do what: roles, members, invitations, teams and project members. */
@Injectable()
export class AccessChanges {
  constructor(
    private readonly db: CoreDb,
    private readonly orgAccess: CachedOrgAccess,
  ) {}

  /**
   * Reads the actor's permissions again in the same transaction, not from the cache: someone demoted a moment
   * ago must not use that minute to promote themselves back.
   */
  async run<T>(
    { orgId, userId }: OrgAccess,
    permission: OrgPermission,
    work: (tx: TenantTx, actor: OrgAccess) => Promise<T>,
  ): Promise<T> {
    return await this.inTurn({ orgId, userId }, async (tx) => {
      const actor = await readOrgAccess(tx, orgId, userId);
      if (!actor) throw new AppError('not_found');
      if (!actor.permissions.has(permission)) throw new AppError('forbidden');
      return await work(tx, actor);
    });
  }

  /** For someone who is not a member yet. The work must establish by itself why this is allowed. */
  async inTurn<T>(scope: { orgId: string; userId: string }, work: (tx: TenantTx) => Promise<T>): Promise<T> {
    let result: T;
    try {
      result = await this.db.tenant(scope, async (tx) => {
        // Changes in one organization take turns. Otherwise two could each pass a check that the other makes false.
        await sql`select pg_advisory_xact_lock(hashtextextended(${`roles:${scope.orgId}`}, 0))`.execute(tx);
        const done = await work(tx);
        // Ends live updates for whoever lost access, and lets open pages read their permissions again.
        await appendEvent(tx, {
          type: 'access.changed',
          orgId: scope.orgId,
          aggregateId: scope.orgId,
          payload: {},
        });
        return done;
      });
    } catch (error) {
      if (isConstraint(error, 'organization_requires_owner')) {
        throw new AppError('rule_violated', 'An organization needs at least one owner');
      }
      throw error;
    }
    await this.orgAccess.changed(scope.orgId);
    return result;
  }
}

export const isProjectPermission = (key: Permission): boolean =>
  (projectPermissions as readonly string[]).includes(key);

const missingFrom = (actor: OrgAccess, permissions: readonly Permission[]): Permission[] => {
  const holdsAllProjects = actor.permissions.has('project.manage_all');
  return permissions.filter(
    (key) => !(isProjectPermission(key) ? holdsAllProjects : actor.permissions.has(key)),
  );
};

export const holds = (actor: OrgAccess, permissions: readonly Permission[]): boolean =>
  missingFrom(actor, permissions).length === 0;

/** Nobody can hand out, or take away, a permission they do not have themselves. */
export function requireHeld(actor: OrgAccess, permissions: readonly Permission[]): void {
  const missing = missingFrom(actor, permissions);
  if (missing.length > 0)
    throw new AppError('forbidden', `You do not have these permissions yourself: ${missing.join(', ')}`);
}

/** A role that the actor may give to a member of the organization. */
export async function readAssignableRole(tx: TenantTx, actor: OrgAccess, roleId: string): Promise<Role> {
  const role = await readRole(tx, actor.orgId, roleId).catch((error: unknown) => {
    if (error instanceof AppError) return null;
    throw error;
  });
  if (role?.scope !== 'org') {
    throw new AppError('invalid_reference', 'That role does not exist in this organization');
  }
  requireHeld(actor, role.permissions);
  return role;
}
