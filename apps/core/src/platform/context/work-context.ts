import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Facts about the current request or job, added to every log line it writes.
 * For logging only. Authorization and tenant scope are always passed as arguments, where a reviewer
 * and the compiler can see them.
 */
export interface WorkContext {
  requestId?: string;
  ip?: string;
  jobId?: string;
  orgId?: string;
  userId?: string;
}

export const workContext = new AsyncLocalStorage<WorkContext>();
