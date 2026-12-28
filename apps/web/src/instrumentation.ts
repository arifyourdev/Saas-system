/** Runs once, before the first request. */
export async function register(): Promise<void> {
  // Next.js also compiles this for a runtime without processes, and leaves the import out there.
  if (process.env.NEXT_RUNTIME === 'nodejs') (await import('./check-settings')).checkSettings();
}
