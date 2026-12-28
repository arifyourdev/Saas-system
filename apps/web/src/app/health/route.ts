import { publicConfig } from '@/lib/config';

export const dynamic = 'force-dynamic';

/** For the load balancer. Needs nothing else to be up: the pages work out what to say when the API is away. */
export function GET(): Response {
  publicConfig();
  return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
}
