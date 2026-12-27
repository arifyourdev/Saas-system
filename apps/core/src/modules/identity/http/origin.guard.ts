import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

import { AppError } from '../../../platform/errors/app-error.js';
import { IDENTITY_CONFIG, type IdentityConfig } from '../identity.config.js';

/**
 * Sign-in routes use cookies, which browsers attach whoever makes the request. Browsers also state the page
 * a POST came from and pages cannot change it, so requests from other sites are refused.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  constructor(@Inject(IDENTITY_CONFIG) private readonly config: IdentityConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const { method, headers } = context.switchToHttp().getRequest<FastifyRequest>();
    if (method === 'GET' || this.config.CORS_ORIGINS.includes(headers.origin ?? '')) return true;
    throw new AppError('forbidden', 'This request must come from the web application');
  }
}
