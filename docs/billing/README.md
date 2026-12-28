# Subscriptions and billing

Milestone 9. Organizations can buy a plan, change it, cancel it, and find their invoices. Stripe takes the money and keeps
the cards. We keep a copy of what we need to decide what an organization may use.

## Try it

Without Stripe everything runs and nothing can be bought: `paymentsAvailable` is `false`. To buy something with test
cards you need a free Stripe account and the [Stripe CLI](https://docs.stripe.com/stripe-cli).

```bash
pnpm install
pnpm setup:env             # adds the STRIPE_ variables, still empty, to your .env
pnpm dev:infra             # applies the new migration
```

1. In the Stripe dashboard, open a **sandbox** and copy its secret key (`sk_test_...`) into `STRIPE_SECRET_KEY` in `.env`.
2. Run `stripe listen --forward-to localhost:3000/v1/webhooks/stripe` and leave it running. Copy the secret that it prints
   (`whsec_...`) into `STRIPE_WEBHOOK_SECRETS`.
3. Create the products, prices and portal settings, then start the application:

```bash
pnpm setup:payments        # proposes $12 a month and $120 a year for each member; see "Prices" below
pnpm dev:api               # terminal 1
pnpm dev:worker            # terminal 2; copies what happens at Stripe
```

Sign in and create an organization as in the [membership guide](../membership/README.md), then:

```bash
curl -s localhost:3000/v1/orgs/$ORG/billing -H "authorization: Bearer $TOKEN"
curl -s localhost:3000/v1/orgs/$ORG/billing/checkout -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"plan":"pro","interval":"month"}'
```

Open the `url` from the answer and pay with card `4242 4242 4242 4242`, any future date and any code. A second later the
first command shows the Pro plan.

## Folders

```text
apps/core/src/
├── modules/billing/
│   ├── domain/              What counts as news, which of several subscriptions counts
│   ├── application/         Copying from Stripe, the owner's actions, prices, invoices, webhooks
│   ├── infrastructure/      payment-provider.ts, the only code that knows Stripe, and the account setup
│   ├── http/                Billing, plans, webhooks
│   └── worker/              Keeps both sides in step
├── modules/entitlements/worker/   The warning at 80% of the storage
└── setup-payments.ts        pnpm setup:payments
packages/contracts/src/billing.ts
db/migrations/20261228001700_subscriptions_billing.sql
apps/core/test/integration/fake-stripe.ts   An imitation of Stripe that remembers
```

## Endpoints

All but the last two start with `/v1/orgs/{orgId}/billing`. The [API description](../api/openapi.json) has every field.

| Endpoint | Permission | Does |
|---|---|---|
| `GET /` | `billing.read` | Plan that applies, subscription, price, seats, days of trial left to use |
| `POST /checkout` | `billing.manage` | Returns the address of a Stripe page to buy a first plan |
| `POST /portal` | `billing.manage` | Returns the address of a Stripe page for card, billing address and tax number |
| `POST /plan-preview` | `billing.manage` | What a change would cost now |
| `PUT /plan` | `billing.manage` | Changes plan or interval at once. `402 payment_failed` if the bank refuses |
| `POST /cancel`, `POST /resume` | `billing.manage` | Ends the plan with the paid period, or takes that back |
| `GET /invoices` | `billing.read` | Newest first. Filter by `status` |
| `GET /invoices/{invoiceId}/links` | `billing.read` | Fresh addresses to download or pay an invoice |
| `GET /payments` | `billing.read` | Newest first, with refunds and failures. Filter by `status` |
| `GET /v1/plans` | None | Now with prices |
| `POST /v1/webhooks/stripe` | Stripe's signature | Something changed at Stripe |

Owners have both permissions, admins only `billing.read`. Amounts are whole numbers of the smallest unit, such as cents.

## The life of a subscription

```mermaid
stateDiagram-v2
  [*] --> trialing: first purchase, 14 days
  [*] --> active: later purchases
  trialing --> active: first payment
  trialing --> past_due: payment fails
  active --> past_due: payment fails
  past_due --> active: a new attempt works
  past_due --> unpaid: Stripe gives up
  unpaid --> active: paid after all
  trialing --> cancelled: cancelled, trial over
  active --> cancelled: cancelled, period over
  past_due --> cancelled: cancelled, at once
  unpaid --> cancelled: cancelled, at once
  cancelled --> [*]
```

| Status | Limits | Who hears about it |
|---|---|---|
| `trialing` | Of the plan | Owners, three days before the end |
| `active` | Of the plan | Nobody |
| `past_due` | Of the plan, while Stripe tries again | Owners, once |
| `unpaid`, `cancelled` | Free | Owners, once |

Nothing is deleted when a plan ends. An organization above the Free limits keeps its data and cannot add more.

## The way of a payment

```mermaid
sequenceDiagram
  participant O as Owner
  participant API as api
  participant S as Stripe
  participant DB as PostgreSQL
  participant W as worker
  O->>API: Buy Pro
  API->>S: Open a payment page
  API-->>O: Its address
  O->>S: Card details, never seen by us
  S->>API: Webhook, signed: something changed
  API->>DB: Event ID and an outbox event, in one transaction
  API-->>S: 200
  W->>S: How is this customer doing now?
  S-->>W: Subscription and invoice
  W->>DB: Copy, audit entry and news, in one transaction
```

## Decisions worth knowing

**Stripe knows who pays; we only copy.** Webhooks, the owner's own changes and a daily check all end in the same function,
which asks Stripe for the present state. So a webhook that is late, repeated, out of order or lost does no lasting harm.
[ADR 0018](../adr/0018-payments-stripe-authoritative.md) compares the alternatives.

**A lost webhook is repaired.** Everyone with a paid plan is compared with Stripe once a day, spread over 24 hours. Someone who
opened a payment page in the last three days is checked every hour, so nobody waits long for what they paid for.

**When Stripe says "slow down", we do.** It allows [25 requests a second](https://docs.stripe.com/rate-limits) of each kind.
A refused event is put off for a second, which does not count as a failed attempt.

**An older answer never replaces a newer one.** Each copy remembers when we asked. If two run at the same time, the one who
asked first loses, even if its answer arrives last.

**"Never heard of this customer" is not "cancelled".** That is Stripe's answer to a key of another account. Treating it as
the end would move every customer to Free on the day someone sets a wrong key.

**The payment page belongs to Stripe.** Card numbers never touch our servers, which keeps us in the simplest class of the card
industry's rules. Only one page is open for each organization, so two people cannot buy the same thing twice.

**Seats follow the members.** The price is for each active member. When someone joins, leaves or is suspended, the worker
tells Stripe the present number, never "one more". Repeating it is harmless. Invitations cost nothing until they are accepted.

**A change is paid now or does not happen.** Moving from monthly to yearly charges the difference at once. If the bank refuses,
the old plan stays as it was. A credit is used for the next invoices.

**Our writes do not carry the owner's name to the retry protection.** A POST with an `Idempotency-Key` counts as done once its
transaction has written something. Here the important step happens at Stripe, afterwards. So billing writes as the system,
and a client can safely try again after Stripe had a problem.

**Every purchase has two audit entries.** One says who asked. The other says what became of it, and is written by the
system, because it can also come from Stripe's dashboard or from a bank.

**A webhook leaves only its ID and type.** Its content has names, addresses and amounts. We do not need them, so we do not store
them. Errors from Stripe also lose their details before they reach the log.

**Enterprise is arranged by hand.** Without a price at Stripe it cannot be bought online. Create the subscription in the Stripe
dashboard for the product `plan_enterprise`. It then appears here by itself. Owners see it but cannot change it.

## Prices

`pnpm setup:payments` creates what is missing and changes nothing that exists.

| Option | Default | Meaning |
|---|---|---|
| `--currency` | `usd` | One currency for everyone in version 1 |
| `--pro-month` | `1200` | For one member and month, in cents |
| `--pro-year` | `12000` | For one member and year, in cents |
| `--live` | Off | Needed for a key that moves real money |

Pass them like this: `pnpm setup:payments --pro-month 1500`. Later, change a price at Stripe: create a new one and move the lookup
key `pro_month` or `pro_year` to it. New customers pay the new price within five minutes. Existing customers keep theirs.

## Configuration

| Variable | Used by | Default in `.env.example` | Meaning |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | API, worker | Empty | Turns payments on |
| `STRIPE_WEBHOOK_SECRETS` | API | Empty | One, or two with a comma while replacing it. The API needs both variables or neither |
| `STRIPE_AUTOMATIC_TAX` | API | `false` | Adds tax. Only after registering for tax at Stripe |
| `STRIPE_API_URL` | API, worker | Not listed | For tests. Refused in production, because it would receive the key |

For the live account, set up at Stripe:

1. **A restricted key** (`rk_live_...`) rather than the secret key. It needs write access to customers, subscriptions, checkout
   sessions and the customer portal, and read access to invoices, payments, charges, products and prices. We could not try
   this list. If something is missing, the log shows `StripePermissionError` with a request ID, and the request logs in
   Stripe's dashboard show what it needed. `setup:payments` also creates products and prices, so run it with the secret key.
2. **A webhook** to `https://<your API>/v1/webhooks/stripe`, with the event types that `setup:payments` prints.
3. **What happens after failed payments:** choose "cancel the subscription" or "mark as unpaid". "Leave past due" would give
   the plan away.
4. **Emails:** turn on receipts. Turn off the emails about failed payments, because we send our own.
   Card networks have rules for reminders before a trial ends. Check Stripe's page about them with your legal adviser.

## Tests

| File | Proves |
|---|---|
| [billing.test.ts](../../apps/core/test/integration/billing.test.ts) | Every path through the life of a subscription, against an imitation of Stripe that remembers |
| [stripe-contract.test.ts](../../apps/core/test/integration/stripe-contract.test.ts) | Stripe's own mock server accepts every request that we send |
| [access.test.ts](../../apps/core/test/integration/access.test.ts) | The new routes are in the permission matrix and the isolation test |
| [billing.test.ts](../../apps/core/test/unit/billing.test.ts) (unit) | What counts as news, which subscription counts, remembering prices |
| [095_billing.sql](../../db/tests/095_billing.sql) | Rights, constraints and the daily check in the database |

**Not tested: the real Stripe.** That needs your account. The steps under "Try it" take a few minutes.

We broke the code on purpose in 40 places. The tests now notice 39 of them. Three gaps showed up this way and were closed.
The last one is a check of the organization that row-level security makes a second time.
The tests also found a real mistake: after Stripe had lost a customer, a repeated request would have brought the lost one back.

## Common mistakes

| Mistake | Result |
|---|---|
| Showing "thank you" and the new plan as soon as the browser returns | The webhook may still be on its way. Wait for the `billing.changed` hint or read again |
| Changing a subscription in our tables | The next copy from Stripe undoes it. Change it at Stripe |
| Using `STRIPE_WEBHOOK_SECRETS` of the dashboard with `stripe listen` | Every webhook gets 400. The CLI has a secret of its own |
| Storing the address of a payment page, portal or invoice | They stop working. Ask for a new one each time |
| Parsing the webhook body before checking the signature | It covers the exact bytes, so it no longer fits |
| Creating a product without the ID `plan_...` | It is not a plan for us, and a subscription to it is ignored |
| Dividing every amount by 100 | Some currencies have no cents. Use the currency's own number of digits |

## Known limits

- One currency, and no billing by consumption. Both were left out of version 1 on purpose.
- A dispute appears after the daily check, not at once.
- Renaming an organization does not rename the customer at Stripe. The billing page there can.
- The warning at 80% covers storage. AI credits follow with Milestone 10.
- If someone manages to buy two subscriptions, the first one counts. The second one is logged as an error, and
  must be cancelled and refunded by hand.
- Thirty days after an organization closes, our copies of its invoices are erased with everything else. Stripe keeps the
  originals, which the law usually requires for years.
- The request quota follows a change of plan within a minute.
- After the payment, Stripe sends the browser to the billing page of the [web app](../web/README.md), which waits for the webhook.

## Checklist

- [x] Free, Pro and Enterprise, with prices from Stripe
- [x] Trial, purchase, change, cancellation, late payment, end
- [x] Limits follow the subscription, and people are warned before the storage is full
- [x] Invoices, payments, refunds and links
- [x] Webhooks: signed, once each, in any order, repaired within a day if lost
- [x] Card details never reach us; webhook contents are not stored; errors carry no customer data
- [x] Every new route is in the permission matrix and the isolation test
- [x] The migration was rolled back and applied again
- [x] The whole flow works on the built image, from registration to an ended plan, against the imitation of Stripe
- [ ] Tried with a real Stripe sandbox (needs your account)
- [x] Milestone 9 approved, 2026-12-28
