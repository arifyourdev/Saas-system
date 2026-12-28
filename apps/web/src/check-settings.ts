import { publicConfig } from './lib/config';

/**
 * A missing setting stops the server when it starts, and not on somebody's screen. Next.js would only write the error
 * down and stay up, so this ends the process itself.
 */
export function checkSettings(): void {
  try {
    publicConfig();
  } catch (error) {
    // eslint-disable-next-line no-console -- The log of a server that is about to stop.
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
