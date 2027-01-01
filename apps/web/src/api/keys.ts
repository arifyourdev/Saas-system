import type { QueryKey } from '@tanstack/react-query';

/**
 * Names of everything kept in the cache. The parts go from general to specific, so that forgetting `tasks` forgets
 * every list of tasks, however it is filtered.
 */
export const keys = {
  me: ['me'],
  sessions: ['me', 'sessions'],
  loginHistory: ['me', 'login-history'],
  myInvitations: ['me', 'invitations'],
  signInOptions: ['sign-in-options'],
  organizations: ['organizations'],
  plans: ['plans'],
  org: (orgId: string) => {
    const org = (...parts: unknown[]) => ['org', orgId, ...parts] as const;
    return {
      all: org(),
      organization: org('organization'),
      access: org('access'),
      members: org('members'),
      invitations: org('invitations'),
      roles: org('roles'),
      teams: org('teams'),
      team: (teamId: string) => org('teams', teamId),
      labels: org('labels'),
      projects: org('projects'),
      /** Everything about any project that is open. */
      anyProject: org('project'),
      project: (projectId: string) => {
        const project = (...parts: unknown[]) => org('project', projectId, ...parts);
        return {
          all: project(),
          detail: project('detail'),
          board: project('board'),
          statuses: project('statuses'),
          milestones: project('milestones'),
          /** The same with how far they are, for pages that show it. Every task that is finished changes it. */
          progress: project('milestones', 'progress'),
          people: project('people'),
          summary: project('summary'),
          activity: project('activity'),
        };
      },
      tasks: org('tasks'),
      anyTask: org('task'),
      task: (taskId: string) => {
        const task = (...parts: unknown[]) => org('task', taskId, ...parts);
        return {
          detail: task('detail'),
          comments: task('comments'),
          files: task('files'),
          activity: task('activity'),
        };
      },
      notifications: org('notifications'),
      preferences: org('notification-preferences'),
      usage: org('usage'),
      billing: org('billing'),
      auditLog: org('audit-log'),
      assistant: org('assistant'),
      /** The list of them, and each that is open. */
      conversations: org('conversations'),
      conversation: (conversationId: string) => org('conversations', conversationId),
      proposal: (proposalId: string) => org('proposal', proposalId),
      aiNotes: org('ai-notes'),
      aiUsage: org('ai-usage'),
    };
  },
} satisfies Record<string, QueryKey | ((...ids: string[]) => unknown)>;
