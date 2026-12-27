import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

import { ApiModule } from './api.module.js';
import { Cache } from './platform/cache/cache.js';
import { loadApiConfig } from './platform/config/config.js';
import { createApiApp } from './platform/http/api-app.js';
import { buildOpenApi } from './platform/http/openapi.js';
import { createLogger } from './platform/logging/logger.js';
import { connectRedis } from './platform/queue/redis.js';

// Writes the API description to the given file. Describing the API needs no database, so none is contacted.
const target = process.argv[2];
if (!target) throw new Error('usage: openapi.js <file>');
const config = loadApiConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL_CORE: 'postgres://unused',
  DATABASE_URL_IDENTITY: 'postgres://unused',
  API_URL: 'http://localhost:3000',
  WEB_URL: 'http://localhost:3100',
  APP_SECRET_KEYS: `unused:${randomBytes(32).toString('base64')}`,
  AUTH_SIGNING_KEYS: `unused:${generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`,
  REDIS_CACHE_URL: 'redis://127.0.0.1:1',
  STORAGE_REGION: 'unused',
  STORAGE_UPLOADS_BUCKET: 'unused-uploads',
  STORAGE_FILES_BUCKET: 'unused-files',
});
const logger = createLogger('openapi', config.LOG_LEVEL);
const redis = connectRedis(config.REDIS_CACHE_URL, logger);
const cache = new Cache(redis, logger);
const app = await createApiApp(ApiModule.register(config, logger, cache), config, logger, cache);
await app.init();
await writeFile(target, `${JSON.stringify(buildOpenApi(app), null, 2)}\n`);
await app.close();
redis.disconnect();
