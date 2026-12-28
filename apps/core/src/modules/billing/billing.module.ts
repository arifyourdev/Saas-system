import { Module, type DynamicModule } from '@nestjs/common';

import type { ApiConfig, WorkerConfig } from '../../platform/config/config.js';
import { BillingSync } from './application/billing-sync.js';
import { Invoices } from './application/invoices.js';
import { ListPlans } from './application/list-plans.js';
import { Prices } from './application/prices.js';
import { Subscriptions } from './application/subscriptions.js';
import { Webhooks } from './application/webhooks.js';
import { BillingController } from './http/billing.controller.js';
import { PlansController } from './http/plans.controller.js';
import { WebhooksController } from './http/webhooks.controller.js';
import { PaymentProvider } from './infrastructure/payment-provider.js';
import { KeepBillingInStep } from './worker/keep-in-step.consumer.js';

@Module({})
export class BillingModule {
  static register(config: ApiConfig): DynamicModule {
    return {
      module: BillingModule,
      controllers: [PlansController, BillingController, WebhooksController],
      providers: [
        { provide: PaymentProvider, useValue: new PaymentProvider(config) },
        BillingSync,
        Invoices,
        ListPlans,
        Prices,
        Subscriptions,
        Webhooks,
      ],
    };
  }
}

/** The worker side: copies from the payment provider, and tells it about members. */
@Module({})
export class BillingWorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: BillingWorkerModule,
      providers: [
        { provide: PaymentProvider, useValue: new PaymentProvider(config) },
        BillingSync,
        KeepBillingInStep,
      ],
      exports: [KeepBillingInStep],
    };
  }
}
