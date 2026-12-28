import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  billingSchema,
  checkoutSchema,
  choosePlanSchema,
  invoiceLinksSchema,
  invoiceListSchema,
  invoiceQuerySchema,
  paymentListSchema,
  paymentQuerySchema,
  planPreviewSchema,
  portalSchema,
  type ChoosePlan,
  type InvoiceQuery,
  type PaymentQuery,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Invoices } from '../application/invoices.js';
import { Subscriptions } from '../application/subscriptions.js';

const invoiceParams = z.object({ orgId: z.uuid(), invoiceId: z.uuid() });

@ApiTags('Billing')
@Controller('orgs/:orgId/billing')
export class BillingController {
  constructor(
    private readonly subscriptions: Subscriptions,
    private readonly invoices: Invoices,
  ) {}

  @Get()
  @Requires('billing.read')
  @Endpoint({ summary: 'The plan of this organization, and what it costs', response: billingSchema })
  read(@CurrentAccess() access: OrgAccess) {
    return this.subscriptions.read(access);
  }

  @Post('checkout')
  @Requires('billing.manage')
  @Endpoint({ summary: 'Open a page to buy a first plan', response: checkoutSchema, status: 201 })
  checkout(@CurrentAccess() access: OrgAccess, @Body({ schema: choosePlanSchema }) body: ChoosePlan) {
    return this.subscriptions.checkout(access, body);
  }

  @Post('portal')
  @Requires('billing.manage')
  @Endpoint({
    summary: 'Open a page to change the card, the billing address or the tax number',
    response: portalSchema,
    status: 201,
  })
  portal(@CurrentAccess() access: OrgAccess) {
    return this.subscriptions.portal(access);
  }

  @Post('plan-preview')
  @Requires('billing.manage')
  @Endpoint({ summary: 'What another plan or interval would cost now', response: planPreviewSchema })
  preview(@CurrentAccess() access: OrgAccess, @Body({ schema: choosePlanSchema }) body: ChoosePlan) {
    return this.subscriptions.preview(access, body);
  }

  @Put('plan')
  @Requires('billing.manage')
  @Endpoint({ summary: 'Change a paid plan or its interval, at once', response: billingSchema })
  changePlan(@CurrentAccess() access: OrgAccess, @Body({ schema: choosePlanSchema }) body: ChoosePlan) {
    return this.subscriptions.changePlan(access, body);
  }

  @Post('cancel')
  @Requires('billing.manage')
  @Endpoint({ summary: 'Return to the Free plan when the paid time is over', response: billingSchema })
  cancel(@CurrentAccess() access: OrgAccess) {
    return this.subscriptions.cancel(access);
  }

  @Post('resume')
  @Requires('billing.manage')
  @Endpoint({ summary: 'Take back a cancellation before it takes effect', response: billingSchema })
  resume(@CurrentAccess() access: OrgAccess) {
    return this.subscriptions.resume(access);
  }

  @Get('invoices')
  @Requires('billing.read')
  @Endpoint({ summary: 'List invoices, the newest first', response: invoiceListSchema })
  listInvoices(
    @CurrentAccess() access: OrgAccess,
    @Query({ schema: invoiceQuerySchema }) query: InvoiceQuery,
  ) {
    return this.invoices.list(access, query);
  }

  @Get('invoices/:invoiceId/links')
  @Requires('billing.read')
  @Endpoint({ summary: 'Get addresses to download an invoice or pay it', response: invoiceLinksSchema })
  invoiceLinks(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: invoiceParams }) { invoiceId }: z.infer<typeof invoiceParams>,
  ) {
    return this.invoices.links(access, invoiceId);
  }

  @Get('payments')
  @Requires('billing.read')
  @Endpoint({ summary: 'List payments, the newest first', response: paymentListSchema })
  listPayments(
    @CurrentAccess() access: OrgAccess,
    @Query({ schema: paymentQuerySchema }) query: PaymentQuery,
  ) {
    return this.invoices.payments(access, query);
  }
}
