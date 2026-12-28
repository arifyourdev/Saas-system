import { redirect } from 'next/navigation';

export default async function Page({ params }: PageProps<'/orgs/[orgId]/settings'>) {
  const { orgId } = await params;
  redirect(`/orgs/${orgId}/settings/general`);
}
