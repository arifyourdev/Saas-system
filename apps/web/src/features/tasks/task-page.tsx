'use client';

import { useRouter } from 'next/navigation';

import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';
import { useLook } from '../projects/presence';
import { useTask } from './queries';
import { TaskView } from './task-view';

export function TaskPage({ taskId }: { taskId: string }) {
  const { orgId } = useOrg();
  const router = useRouter();
  const { data } = useTask(taskId);
  return (
    <div className="mx-auto max-w-5xl bg-panel px-4 py-5 sm:my-6 sm:rounded-lg sm:border sm:border-line sm:p-7">
      <Title text={data ? `${data.key} ${data.title}` : undefined} />
      {data ? <Look projectId={data.projectId} taskId={taskId} /> : null}
      <TaskView
        taskId={taskId}
        onGone={({ projectId }) => {
          router.replace(`/orgs/${orgId}/projects/${projectId}/board`);
        }}
      />
    </div>
  );
}

function Look({ projectId, taskId }: { projectId: string; taskId: string }) {
  useLook(projectId, taskId);
  return null;
}
