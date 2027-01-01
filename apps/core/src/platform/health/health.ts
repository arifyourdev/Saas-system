import { Controller, Get, Inject, Module, Res, VERSION_NEUTRAL, type DynamicModule } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { Public } from '../http/access.js';
import { LOGGER, type Logger } from '../logging/logger.js';
import { version } from '../version.js';

export type HealthChecks = Record<string, () => Promise<unknown>>;

const HEALTH_CHECKS = Symbol('HEALTH_CHECKS');
const timeoutMs = 2_000;

@ApiExcludeController()
@Public()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
class HealthController {
  constructor(
    @Inject(HEALTH_CHECKS) private readonly checks: HealthChecks,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Is the process running? Checks nothing else: restarting it would not repair a database. */
  @Get('live')
  live(): { status: 'ok'; version: string } {
    return { status: 'ok', version };
  }

  /** Can it do useful work now? */
  @Get('ready')
  async ready(@Res({ passthrough: true }) reply: FastifyReply): Promise<Record<string, unknown>> {
    const results = await Promise.all(
      Object.entries(this.checks).map(
        async ([name, check]) => [name, await this.passes(name, check)] as const,
      ),
    );
    const ok = results.every(([, up]) => up);
    void reply.status(ok ? 200 : 503);
    return {
      status: ok ? 'ok' : 'unavailable',
      checks: Object.fromEntries(results.map(([name, up]) => [name, up ? 'up' : 'down'])),
    };
  }

  private async passes(name: string, check: () => Promise<unknown>): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`no answer in ${timeoutMs} ms`));
      }, timeoutMs);
    });
    try {
      await Promise.race([check(), timeout]);
      return true;
    } catch (err) {
      this.logger.warn({ err, check: name }, 'health check failed');
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}

type Service = abstract new (...args: never[]) => unknown;

@Module({})
export class HealthModule {
  /** Give the services to check and what to ask of them. Their modules must be global. */
  static register<const T extends Service[]>(
    sources: T,
    toChecks: (...services: { [K in keyof T]: InstanceType<T[K]> }) => HealthChecks,
  ): DynamicModule {
    return {
      module: HealthModule,
      controllers: [HealthController],
      providers: [{ provide: HEALTH_CHECKS, inject: sources, useFactory: toChecks }],
    };
  }
}
