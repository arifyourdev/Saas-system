import { startStack } from './stack.ts';

/** With STACK_RUNNING=1 the tests use what `node e2e/stack.ts` started, which saves time while writing them. */
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  return process.env['STACK_RUNNING'] ? undefined : await startStack();
}
