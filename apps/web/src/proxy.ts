import { NextResponse, type NextRequest } from 'next/server';

import { publicConfig } from '@/lib/config';
import { contentSecurityPolicy } from '@/lib/content-security-policy';

/** Runs before every page. Next.js reads the nonce from the policy and adds it to its own scripts. */
export function proxy(request: NextRequest): NextResponse {
  const nonce = crypto.randomUUID().replaceAll('-', '');
  const policy = contentSecurityPolicy(nonce, publicConfig(), process.env.NODE_ENV === 'development');
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = { matcher: '/((?!_next/static|_next/image|health|favicon.ico|icon.svg).*)' };
