import type { Project } from '@saas/contracts';

import type { Tone } from '@/ui/badge';

export const projectStatusLook: Record<Project['status'], { name: string; tone: Tone }> = {
  planned: { name: 'Planned', tone: 'neutral' },
  active: { name: 'Active', tone: 'brand' },
  paused: { name: 'Paused', tone: 'warn' },
  completed: { name: 'Completed', tone: 'good' },
  cancelled: { name: 'Cancelled', tone: 'neutral' },
};
export const visibilityNames: Record<Project['visibility'], string> = {
  org: 'Open to the organization',
  private: 'Private, only for its members',
};
