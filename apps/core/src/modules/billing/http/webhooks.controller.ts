import { Controller, Post, Req, type RawBodyRequest } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { acceptedSchema } from '@saas/contracts';
import type { FastifyRequest } from 'fastify';

import { Public } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Webhooks } from '../application/webhooks.js';

@ApiTags('Webhooks')
@Controller('webhooks/stripe')
export class WebhooksController {
  constructor(private readonly webhooks: Webhooks) {}

  /** Public, because Stripe has no account here. The signature proves who sent it. */
  @Post()
  @Public()
  @Endpoint({ summary: 'For Stripe only: something changed there', response: acceptedSchema })
  async receive(@Req() request: RawBodyRequest<FastifyRequest>) {
    // The signature covers the exact bytes, so the parsed body is of no use here.
    const signature = request.headers['stripe-signature'];
    await this.webhooks.receive(
      request.rawBody ?? Buffer.alloc(0),
      typeof signature === 'string' ? signature : '',
    );
    return { status: 'accepted' } as const;
  }
}
