import type { PublicConfig } from './config';

/**
 * What a page may load and run. Even if someone finds a way to put markup into a page, their script has no nonce and
 * does not run, and their form or image has nowhere to send data.
 */
export function contentSecurityPolicy(
  nonce: string,
  { apiUrl, realtimeUrl, storageUrl }: PublicConfig,
  development: boolean,
): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    // React needs eval in development to show where an error came from.
    'script-src': [`'nonce-${nonce}'`, "'strict-dynamic'", ...(development ? ["'unsafe-eval'"] : [])],
    // In development the tools add styles without a nonce.
    'style-src': ["'self'", development ? "'unsafe-inline'" : `'nonce-${nonce}'`],
    'img-src': ["'self'", 'data:', 'blob:'],
    'connect-src': ["'self'", apiUrl, storageUrl, realtimeUrl.replace(/^http/, 'ws')],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}
