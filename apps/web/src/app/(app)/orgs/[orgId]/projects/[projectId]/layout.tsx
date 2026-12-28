import { ProjectShell } from '@/features/projects/project-shell';

export default async function ProjectLayout({
  children,
  params,
}: LayoutProps<'/orgs/[orgId]/projects/[projectId]'>) {
  const { projectId } = await params;
  return <ProjectShell projectId={projectId}>{children}</ProjectShell>;
}
