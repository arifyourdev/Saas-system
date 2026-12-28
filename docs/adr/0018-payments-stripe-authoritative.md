# ADR 0018: Stripe decides who pays, and we copy its state

Status: accepted, 2026-12-28

## 1. Context

Organizations buy plans for a price per member. Payments fail, are repeated, refunded and disputed, partly without anyone using our product. Decision D3 chose Stripe.

## 2. Problem

Which system is right when the two disagree, and how do they stay in step although messages between them can be late, repeated, out of order or lost?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| We decide, Stripe only charges cards | Full control, but we would build renewals, proration, retries, tax and invoices ourselves |
| Apply the content of each webhook | The usual way. Depends on order, and one lost message leaves a wrong state for ever |
| Ask Stripe whenever limits are checked | Always right, but every request would wait for Stripe and fail with it |
| **Treat a webhook as "look again", and copy the present state** | One path for every cause. Costs a few more requests to Stripe |

| How people pay | Assessment |
|---|---|
| Card form in our pages (Stripe Elements) | Fits our design best, but we take on more of the card industry's rules and handle bank confirmations |
| **Stripe's hosted page for the purchase, our own API for changes** | Cards never touch us. Changes stay in our product, with permission checks and an audit log |
| Everything in Stripe's customer portal | Least work, but it does not know our roles, and the audit log would not know who cancelled |

| How plans are linked to prices | Assessment |
|---|---|
| Price IDs in configuration | Differ between sandbox and live, and each new price needs a deployment |
| **Fixed product IDs, and lookup keys for prices** | The same names everywhere. A price changes at Stripe, without a deployment |

## 4. Selected solution

`BillingSync.run(orgId)` reads the customer, their subscriptions and invoices from Stripe and saves them in one transaction, with the audit entry and the events for others. Webhooks, the owner's actions and a daily check all call it. The time of asking decides which of two answers is newer. Limits are read from our copy.

## 5. Reasons for selection

A state that is read again is right whatever happened before. Rules about order and repetition, where such systems usually go wrong, are not needed at all.

## 6. Advantages

- A lost webhook is repaired within a day, or with the owner's next change
- The product works on while Stripe is away; only buying and changing wait
- Changes made in the Stripe dashboard arrive by themselves

## 7. Disadvantages

- Each webhook costs two to four requests to Stripe
- A new plan applies about a second after the payment, not at the same moment
- The application needs a key that can read customers and change subscriptions

## 8. Scalability implications

Stripe allows 100 requests a second in live mode, and 25 of each kind ([limits](https://docs.stripe.com/rate-limits)). A daily check needs up to 13 requests for one organization. With 5,000 paying organizations that is about 65,000 a day, or one a second, because each hour takes its share. Events that Stripe refuses for being too many are put off, not failed. Beyond 100,000 paying organizations, ask Stripe for a higher limit or check less often.

## 9. Security implications

The webhook address is public, so its signature is checked over the raw bytes and its content is not trusted beyond the customer it names. Only the event ID and type are stored. The realtime process and the AI service never get the key. No tool of the AI agent can reach billing.

## 10. Future migration strategy

`PaymentProvider` is the only class that knows Stripe, and speaks our words. A merchant of record such as Paddle would replace that class, the setup command and the signature check. There is no interface yet, because there is only one provider.
