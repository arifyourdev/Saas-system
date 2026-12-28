import type { ProjectDetail, ProjectPermission } from '@saas/contracts';

/** An archived project can be read, and be brought back or deleted. */
const whileArchived = new Set<ProjectPermission>([
  'project.read',
  'project.update',
  'project.delete',
  'project.manage_members',
  'report.read',
]);

export const mayIn =
  (project: Pick<ProjectDetail, 'permissions' | 'archivedAt'> | undefined) =>
  (permission: ProjectPermission): boolean =>
    (project?.permissions.includes(permission) ?? false) &&
    (project?.archivedAt === null || whileArchived.has(permission));
