import { join } from 'node:path';

import type { NextConfig } from 'next';

const config: NextConfig = {
  // One folder with only the files the server needs. The container image consists of little else.
  output: 'standalone',
  outputFileTracingRoot: join(import.meta.dirname, '../..'),
  poweredByHeader: false,
  // Starting it must not write files into the repository.
  agentRules: false,
  devIndicators: false,
  reactStrictMode: true,
  // The few pages that are kept, such as the prices, stay in memory. The disk of the container cannot be written to.
  experimental: { isrFlushToDisk: false, agentUpgrade: false },
  // The content security policy is different for every request, so it is set in src/proxy.ts.
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'x-content-type-options', value: 'nosniff' },
          { key: 'referrer-policy', value: 'strict-origin-when-cross-origin' },
          { key: 'cross-origin-opener-policy', value: 'same-origin' },
          { key: 'permissions-policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
        ],
      },
    ]),
};

export default config;
