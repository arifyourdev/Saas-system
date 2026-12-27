import { z } from 'zod';

/**
 * Every permission in the system. The database holds the same list in core.permissions, and a test compares
 * the two. Code asks for a permission, never for a role, so customers can define their own roles.
 */
export const orgPermissions = [
  'org.read',
  'org.update',
  'org.delete',
  'member.invite',
  'member.update',
  'member.remove',
  'role.manage',
  'team.manage',
  'billing.read',
  'billing.manage',
  'audit.read',
  'security.manage',
  'analytics.read',
  'analytics.read_individual',
  'ai.use',
  'ai.manage',
  'label.manage',
  'project.create',
  'project.read_open',
  'project.manage_all',
] as const;

export const projectPermissions = [
  'project.read',
  'project.update',
  'project.delete',
  'project.manage_members',
  'workflow.manage',
  'milestone.manage',
  'task.create',
  'task.update',
  'task.assign',
  'task.delete',
  'comment.create',
  'comment.moderate',
  'attachment.create',
  'report.read',
] as const;

export type OrgPermission = (typeof orgPermissions)[number];
export type ProjectPermission = (typeof projectPermissions)[number];
export type Permission = OrgPermission | ProjectPermission;

export const permissionSchema = z.enum([...orgPermissions, ...projectPermissions]);
