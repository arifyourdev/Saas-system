import { ApiModule } from './api.module.js';
import { Cache } from './platform/cache/cache.js';
import { loadApiConfig } from './platform/config/config.js';
import { createApiApp } from './platform/http/api-app.js';
import { createLogger } from './platform/logging/logger.js';
import { connectRedis } from './platform/queue/redis.js';
import { closeOnSignal } from './platform/shutdown.js';

const config = loadApiConfig(process.env);
const logger = createLogger('api', config.LOG_LEVEL);
const redis = connectRedis(config.REDIS_CACHE_URL, logger);
const cache = new Cache(redis, logger);
const app = await createApiApp(ApiModule.register(config, logger, cache), config, logger, cache);
closeOnSignal(app, logger);
await app.listen(config.PORT, '0.0.0.0');
logger.info({ port: config.PORT }, 'api ready');
