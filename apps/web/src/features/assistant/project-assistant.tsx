'use client';

import type { ProjectPermission } from '@saas/contracts';
import { Sparkles, MessageSquare } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/ui/button';
import { Menu, MenuGroup, MenuItem, MenuLink } from '@/ui/menu';
import { useOrg } from '../org/org-context';
import { useCanAsk, useStart } from './queries';
import { needsNothingMore, RequestDialog, requests, type Request } from './requests';
import { featureNames } from './run-text';

/** The same as in the API, which refuses the others. */
const needs: Partial<Record<Request, ProjectPermission>> = {
  planning: 'task.create',
  task_generation: 'task.create',
  prioritization: 'task.update',
};

interface ProjectAssistantProps {
  projectId: string;
  may: (permission: ProjectPermission) => boolean;
}

/** Everything the assistant can do with one project. */
export function ProjectAssistant({ projectId, may }: ProjectAssistantProps) {
  const { orgId } = useOrg();
  const canAsk = useCanAsk();
  const start = useStart();
  const [request, setRequest] = useState<Request | null>(null);
  if (!canAsk) return null;
  const offered = (Object.keys(requests) as Request[]).filter((name) => {
    const permission = needs[name];
    return permission === undefined || may(permission);
  });
  return (
    <>
      <Menu
        trigger={
          <Button size="sm" pending={start.isPending}>
            {start.isPending ? null : <Sparkles aria-hidden />}
            <span className="max-sm:sr-only">Assistant</span>
          </Button>
        }
      >
        {offered.map((name) => {
          const { Icon } = requests[name];
          return (
            <MenuItem
              key={name}
              onClick={() => {
                if (needsNothingMore(name))
                  start.mutate({ feature: name, projectId } as Parameters<typeof start.mutate>[0]);
                else setRequest(name);
              }}
            >
              <Icon aria-hidden />
              {featureNames[name]}
            </MenuItem>
          );
        })}
        <MenuGroup label="Or in your own words">
          <MenuLink href={`/orgs/${orgId}/assistant?project=${projectId}`}>
            <MessageSquare aria-hidden />
            Ask about this project
          </MenuLink>
        </MenuGroup>
      </Menu>
      <RequestDialog
        request={request}
        projectId={projectId}
        onClose={() => {
          setRequest(null);
        }}
      />
    </>
  );
}
