'use client';

import type { Invoice, Payment } from '@saas/contracts';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { formatMoney, formatMomentDay, toWords } from '@/lib/format';
import { Badge, type Tone } from '@/ui/badge';
import { Button } from '@/ui/button';
import { Loaded, More } from '@/ui/loaded';
import { Section, Table } from '@/ui/page';
import { useOrg } from '../org/org-context';

const invoiceStatuses: Record<Invoice['status'], { name: string; tone: Tone }> = {
  open: { name: 'To be paid', tone: 'warn' },
  paid: { name: 'Paid', tone: 'good' },
  void: { name: 'Cancelled', tone: 'neutral' },
  uncollectible: { name: 'Not paid', tone: 'bad' },
};
const paymentStatuses: Record<Payment['status'], { name: string; tone: Tone }> = {
  pending: { name: 'Under way', tone: 'neutral' },
  succeeded: { name: 'Paid', tone: 'good' },
  failed: { name: 'Failed', tone: 'bad' },
  refunded: { name: 'Refunded', tone: 'neutral' },
  partially_refunded: { name: 'Partly refunded', tone: 'neutral' },
  disputed: { name: 'Disputed', tone: 'warn' },
};

export function Invoices() {
  const { orgId, keys } = useOrg();
  const path = { orgId };
  const invoices = useList<Invoice>([...keys.billing, 'invoices'], (api, cursor) =>
    ok(api.GET('/v1/orgs/{orgId}/billing/invoices', { params: { path, query: { cursor, limit: 12 } } })),
  );
  const payments = useList<Payment>([...keys.billing, 'payments'], (api, cursor) =>
    ok(api.GET('/v1/orgs/{orgId}/billing/payments', { params: { path, query: { cursor, limit: 12 } } })),
  );
  return (
    <>
      <Section title="Invoices">
        <Loaded query={invoices}>
          {(list) =>
            list.length === 0 ? (
              <p className="text-ink-soft">The first one comes when the free trial ends.</p>
            ) : (
              <Table label="Invoices" head={['Number', 'Date', 'Amount', 'Status', '']}>
                {list.map((invoice) => (
                  <InvoiceRow key={invoice.id} invoice={invoice} />
                ))}
              </Table>
            )
          }
        </Loaded>
        <More query={invoices} />
      </Section>
      {payments.data?.length === 0 ? null : (
        <Section title="Payments">
          <Loaded query={payments}>
            {(list) => (
              <Table label="Payments" head={['Date', 'Amount', 'Paid with', 'Status']}>
                {list.map(({ id, at, amountMinor, refundedMinor, currency, card, status, failureCode }) => (
                  <tr key={id}>
                    <td className="whitespace-nowrap">{formatMomentDay(at)}</td>
                    <td className="whitespace-nowrap tabular-nums">
                      {formatMoney(amountMinor, currency)}
                      {refundedMinor > 0 ? (
                        <span className="text-ink-soft">
                          {' '}
                          ({formatMoney(refundedMinor, currency)} refunded)
                        </span>
                      ) : null}
                    </td>
                    <td>{card ? `${toWords(card.brand)} ending in ${card.last4}` : 'Another way'}</td>
                    <td>
                      <Badge tone={paymentStatuses[status].tone}>{paymentStatuses[status].name}</Badge>
                      {failureCode ? (
                        <span className="ml-2 text-ink-soft">{toWords(failureCode)}</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </Loaded>
          <More query={payments} />
        </Section>
      )}
    </>
  );
}

function InvoiceRow({ invoice }: { invoice: Invoice }) {
  const { orgId } = useOrg();
  const { id, number, status, currency, totalMinor, taxMinor, issuedAt } = invoice;
  // The address opens the invoice for anyone, so it is asked for when it is needed and kept nowhere.
  const open = useAction({
    run: (api) =>
      ok(
        api.GET('/v1/orgs/{orgId}/billing/invoices/{invoiceId}/links', {
          params: { path: { orgId, invoiceId: id } },
        }),
      ),
    onDone: ({ pdfUrl, pageUrl }) => {
      const url = status === 'open' ? (pageUrl ?? pdfUrl) : (pdfUrl ?? pageUrl);
      if (url) window.location.assign(url);
    },
  });
  const name = number ?? 'Invoice';
  const action = status === 'open' ? 'Pay' : 'Download';
  return (
    <tr>
      <td className="font-medium whitespace-nowrap">{name}</td>
      <td className="whitespace-nowrap">{formatMomentDay(issuedAt)}</td>
      <td className="whitespace-nowrap tabular-nums">
        {formatMoney(totalMinor, currency)}
        {taxMinor > 0 ? (
          <span className="text-ink-soft"> (tax {formatMoney(taxMinor, currency)})</span>
        ) : null}
      </td>
      <td>
        <Badge tone={invoiceStatuses[status].tone}>{invoiceStatuses[status].name}</Badge>
      </td>
      <td className="text-right">
        <Button
          size="sm"
          look={status === 'open' ? 'primary' : 'secondary'}
          pending={open.isPending}
          aria-label={`${action} ${name}`}
          onClick={() => {
            open.mutate();
          }}
        >
          {action}
        </Button>
      </td>
    </tr>
  );
}
