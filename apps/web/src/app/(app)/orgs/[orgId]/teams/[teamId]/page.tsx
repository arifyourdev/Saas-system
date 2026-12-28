import { TeamPage } from '@/features/teams/team-page';

export default async function Page({ params }: PageProps<'/orgs/[orgId]/teams/[teamId]'>) {
  const { teamId } = await params;
  return <TeamPage teamId={teamId} />;
}
