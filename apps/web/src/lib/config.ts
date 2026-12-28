import 'server-only';

import { z } from 'zod';

const origin = z
  .url({ protocol: /^https?$/ })
  .refine((value) => new URL(value).origin === value, 'expected scheme and host only');

/**
 * Read while running, not while building, so the same image can move from staging to production. Everything here ends
 * up in the browser. Never add a secret.
 */
const schema = z.object({
  APP_NAME: z.string().min(1).max(40).default('SaaS System'),
  API_URL: origin,
  REALTIME_URL: origin,
  /** Where browsers send files. */
  STORAGE_PUBLIC_URL: origin,
});

export interface PublicConfig {
  appName: string;
  apiUrl: string;
  realtimeUrl: string;
  storageUrl: string;
}

let loaded: PublicConfig | undefined;

export function publicConfig(): PublicConfig {
  if (loaded) return loaded;
  const present = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ''));
  const result = schema.safeParse(present);
  if (!result.success) {
    const names = result.error.issues.map((issue) => issue.path.join('.'));
    throw new Error(`Invalid configuration: ${names.join(', ')}`);
  }
  const { APP_NAME, API_URL, REALTIME_URL, STORAGE_PUBLIC_URL } = result.data;
  loaded = { appName: APP_NAME, apiUrl: API_URL, realtimeUrl: REALTIME_URL, storageUrl: STORAGE_PUBLIC_URL };
  return loaded;
}

/** For pages that this server fills in itself. Inside a cluster the API can have a shorter way in. */
export const internalApiUrl = (): string => process.env['API_INTERNAL_URL'] || publicConfig().apiUrl;
