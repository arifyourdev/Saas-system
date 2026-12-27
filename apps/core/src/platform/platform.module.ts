import { Global, Module, type DynamicModule, type ValueProvider } from '@nestjs/common';

import { CoreDb } from './database/core-db.js';
import { LOGGER, type Logger } from './logging/logger.js';

/** What every process and module needs: the logger and tenant-scoped data access. */
@Global()
@Module({})
export class PlatformModule {
  static register(
    config: { DATABASE_URL_CORE: string; DATABASE_POOL_SIZE: number },
    logger: Logger,
    extra: ValueProvider[] = [],
  ): DynamicModule {
    return {
      module: PlatformModule,
      providers: [
        ...extra,
        { provide: LOGGER, useValue: logger },
        {
          provide: CoreDb,
          useFactory: () =>
            new CoreDb({ url: config.DATABASE_URL_CORE, size: config.DATABASE_POOL_SIZE, logger }),
        },
      ],
      exports: [LOGGER, CoreDb, ...extra.map((provider) => provider.provide)],
    };
  }
}
