import { TaskPage } from '@/features/tasks/task-page';

export default async function Page({ params }: PageProps<'/orgs/[orgId]/tasks/[taskId]'>) {
  const { taskId } = await params;
  return <TaskPage taskId={taskId} />;
}
