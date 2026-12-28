import { redirect } from 'next/navigation';

/** Links in emails lead here. */
export default async function ProjectPage({ params }: PageProps<'/orgs/[orgId]/projects/[projectId]'>) {
  const { orgId, projectId } = await params;
  redirect(`/orgs/${orgId}/projects/${projectId}/board`);
}
