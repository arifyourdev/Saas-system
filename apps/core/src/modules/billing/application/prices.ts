import { Inject, Injectable } from '@nestjs/common';

import { LOGGER, type Logger } from '../../../platform/logging/logger.js';
import { PaymentProvider, type ProviderPrice } from '../infrastructure/payment-provider.js';

const freshMs = 5 * 60_000;
const retryMs = 30_000;

/**
 * Prices for the public page, kept in memory. Visitors must neither wait for the payment provider nor be able to
 * send it a request each. If it does not answer, the last known prices stay.
 */
@Injectable()
export class Prices {
  #known: ProviderPrice[] = [];
  #askAgainAt = 0;
  #asking: Promise<void> | null = null;

  constructor(
    private readonly provider: PaymentProvider,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async list(plans: readonly string[]): Promise<ProviderPrice[]> {
    if (this.provider.available && Date.now() >= this.#askAgainAt) {
      await (this.#asking ??= this.ask(plans).finally(() => (this.#asking = null)));
    }
    return this.#known;
  }

  private async ask(plans: readonly string[]): Promise<void> {
    try {
      this.#known = await this.provider.listPrices(plans);
      this.#askAgainAt = Date.now() + freshMs;
    } catch (err) {
      this.#askAgainAt = Date.now() + retryMs;
      this.logger.error({ err }, 'could not read the prices');
    }
  }
}
