import { Injectable } from '@nestjs/common';
import type { Invoice, InvoiceLinks, InvoiceQuery, Payment, PaymentQuery } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { PaymentProvider } from '../infrastructure/payment-provider.js';

const toText = (date: Date | null): string | null => date?.toISOString() ?? null;

/** Copies for reading. They stay readable while the provider is away. */
@Injectable()
export class Invoices {
  constructor(
    private readonly db: CoreDb,
    private readonly provider: PaymentProvider,
  ) {}

  async list(access: OrgAccess, { status, ...page }: InvoiceQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) => {
      let query = tx
        .selectFrom('invoices')
        .select(['id', 'number', 'status', 'currency', 'subtotal_minor', 'tax_minor', 'total_minor'])
        .select(['amount_paid_minor', 'issued_at', 'due_at', 'paid_at'])
        .where('org_id', '=', access.orgId);
      if (status) query = query.where('status', '=', status);
      return readPage(query, page, {
        by: sql`issued_at`,
        type: 'timestamptz',
        descending: true,
        id: sql`id`,
      });
    });
    return {
      data: rows.map((row): Invoice => ({
        id: row.id,
        number: row.number,
        status: row.status as Invoice['status'],
        currency: row.currency,
        subtotalMinor: Number(row.subtotal_minor),
        taxMinor: Number(row.tax_minor),
        totalMinor: Number(row.total_minor),
        amountPaidMinor: Number(row.amount_paid_minor),
        issuedAt: row.issued_at.toISOString(),
        dueAt: toText(row.due_at),
        paidAt: toText(row.paid_at),
      })),
      nextCursor,
    };
  }

  /** Asked for each time, because the provider's addresses stop working after a while. */
  async links(access: OrgAccess, id: string): Promise<InvoiceLinks> {
    const invoice = await this.db.tenant(access, (tx) =>
      tx
        .selectFrom('invoices')
        .select('provider_invoice_id')
        .where('org_id', '=', access.orgId)
        .where('id', '=', id)
        .executeTakeFirst(),
    );
    if (!invoice) throw new AppError('not_found');
    return await this.provider.readInvoiceLinks(invoice.provider_invoice_id);
  }

  async payments(access: OrgAccess, { status, ...page }: PaymentQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) => {
      let query = tx
        .selectFrom('payments')
        .select(['id', 'invoice_id', 'status', 'currency', 'amount_minor', 'refunded_minor'])
        .select(['failure_code', 'card_brand', 'card_last4', 'created_at'])
        .where('org_id', '=', access.orgId);
      if (status) query = query.where('status', '=', status);
      return readPage(query, page, {
        by: sql`created_at`,
        type: 'timestamptz',
        descending: true,
        id: sql`id`,
      });
    });
    return {
      data: rows.map((row): Payment => ({
        id: row.id,
        invoiceId: row.invoice_id,
        status: row.status as Payment['status'],
        currency: row.currency,
        amountMinor: Number(row.amount_minor),
        refundedMinor: Number(row.refunded_minor),
        failureCode: row.failure_code,
        card: row.card_brand && row.card_last4 ? { brand: row.card_brand, last4: row.card_last4 } : null,
        at: row.created_at.toISOString(),
      })),
      nextCursor,
    };
  }
}
