import { publicConfig } from '@/lib/config';

export const dynamic = 'force-dynamic';

/** For the load balancer. Needs nothing else to be up: the pages work out what to say when the API is away. */
export function GET(): Response {
  publicConfig();
  // The commit this was built from. apps/web/Dockerfile writes it into the image.
  const version = process.env['APP_VERSION'] || 'dev';
  return Response.json({ status: 'ok', version }, { headers: { 'cache-control': 'no-store' } });
}
