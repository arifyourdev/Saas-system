-- migrate:up
-- Money is stored in minor units (cents) as bigint, with its currency. Never as a floating-point number.

CREATE TABLE core.plans (
  key text PRIMARY KEY,
  name text NOT NULL,
  position int NOT NULL,
  provider_price_id text UNIQUE,
  is_public boolean NOT NULL DEFAULT true
);
COMMENT ON TABLE core.plans IS 'Plans on offer. Prices live with the payment provider, so the two cannot disagree.';

CREATE TABLE core.plan_limits (
  plan_key text NOT NULL REFERENCES core.plans,
  metric text NOT NULL CHECK (metric IN ('seats', 'projects', 'storage_bytes', 'api_requests_per_minute', 'ai_credits_per_month')),
  max_value bigint CHECK (max_value >= 0),
  PRIMARY KEY (plan_key, metric)
);
COMMENT ON TABLE core.plan_limits IS 'Limit for each plan. A null max_value means unlimited.';

CREATE TABLE core.limit_overrides (
  org_id uuid NOT NULL REFERENCES core.organizations,
  metric text NOT NULL,
  max_value bigint CHECK (max_value >= 0),
  reason text NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (org_id, metric)
);
COMMENT ON TABLE core.limit_overrides IS 'Limits negotiated with one organization.';

CREATE TABLE core.billing_customers (
  org_id uuid PRIMARY KEY REFERENCES core.organizations,
  provider text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe')),
  provider_customer_id text NOT NULL,
  billing_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_customer_id)
);
COMMENT ON TABLE core.billing_customers IS 'Links an organization to its customer record at the payment provider.';

CREATE TABLE core.subscriptions (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  plan_key text NOT NULL REFERENCES core.plans,
  status text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'unpaid', 'incomplete', 'cancelled')),
  provider_subscription_id text UNIQUE,
  seats int NOT NULL DEFAULT 1 CHECK (seats > 0),
  current_period_start timestamptz,
  current_period_end timestamptz,
  trial_ends_at timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  cancelled_at timestamptz,
  provider_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  CONSTRAINT subscriptions_cancelled_at CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT subscriptions_period CHECK (current_period_end > current_period_start)
);
CREATE UNIQUE INDEX subscriptions_one_live ON core.subscriptions (org_id) WHERE status <> 'cancelled';
CREATE INDEX subscriptions_plan_idx ON core.subscriptions (plan_key);
COMMENT ON TABLE core.subscriptions IS 'Subscription history, with at most one live row. Free organizations have one without a provider ID.';
COMMENT ON COLUMN core.subscriptions.provider_updated_at IS 'Webhooks can arrive out of order. An update older than this is ignored.';

CREATE TABLE core.invoices (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  subscription_id uuid,
  provider_invoice_id text NOT NULL UNIQUE,
  number text,
  status text NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'void', 'uncollectible')),
  currency text NOT NULL CHECK (currency ~ '^[a-z]{3}$'),
  subtotal_minor bigint NOT NULL,
  tax_minor bigint NOT NULL DEFAULT 0,
  total_minor bigint NOT NULL,
  amount_paid_minor bigint NOT NULL DEFAULT 0,
  issued_at timestamptz,
  due_at timestamptz,
  paid_at timestamptz,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, subscription_id) REFERENCES core.subscriptions
);
CREATE INDEX invoices_list_idx ON core.invoices (org_id, issued_at DESC);
CREATE INDEX invoices_subscription_idx ON core.invoices (org_id, subscription_id);
COMMENT ON TABLE core.invoices IS 'Copy of the provider''s invoices, for display. The provider is authoritative.';

CREATE TABLE core.payments (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  invoice_id uuid,
  provider_payment_id text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded', 'partially_refunded', 'disputed')),
  currency text NOT NULL CHECK (currency ~ '^[a-z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor BETWEEN 0 AND amount_minor),
  failure_code text,
  card_brand text,
  card_last4 text CHECK (card_last4 ~ '^[0-9]{4}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, invoice_id) REFERENCES core.invoices
);
CREATE INDEX payments_list_idx ON core.payments (org_id, created_at DESC);
CREATE INDEX payments_invoice_idx ON core.payments (org_id, invoice_id);
COMMENT ON TABLE core.payments IS 'Payment history. Card brand and last four digits only; card numbers never reach us.';

CREATE TABLE core.usage_counters (
  org_id uuid NOT NULL REFERENCES core.organizations,
  metric text NOT NULL,
  period_start date NOT NULL DEFAULT '-infinity',
  used bigint NOT NULL DEFAULT 0 CHECK (used >= 0),
  reserved bigint NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  PRIMARY KEY (org_id, metric, period_start)
);
COMMENT ON TABLE core.usage_counters IS 'Usage against limits. Running totals such as storage use the period -infinity. AI credits are reserved, then settled.';

CREATE TABLE core.webhook_events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  UNIQUE (provider, provider_event_id)
);
CREATE INDEX webhook_events_pending_idx ON core.webhook_events (received_at) WHERE processed_at IS NULL;
COMMENT ON TABLE core.webhook_events IS 'Verified webhooks, saved before processing. The API can only add rows; the worker reads them.';

CREATE TRIGGER touch BEFORE UPDATE ON core.subscriptions FOR EACH ROW EXECUTE FUNCTION app.touch();

SELECT app.protect_tenant_table(t, 'app_core') FROM unnest(ARRAY[
  'core.limit_overrides', 'core.billing_customers', 'core.subscriptions', 'core.invoices', 'core.payments',
  'core.usage_counters']::regclass[]) t;

GRANT SELECT ON core.plans, core.plan_limits, core.limit_overrides TO app_core;
GRANT SELECT, INSERT, UPDATE ON core.billing_customers, core.subscriptions, core.invoices, core.payments,
  core.usage_counters TO app_core;
GRANT INSERT ON core.webhook_events TO app_core;
GRANT SELECT, UPDATE, DELETE ON core.webhook_events TO app_system;

-- migrate:down
DROP TABLE core.webhook_events, core.usage_counters, core.payments, core.invoices, core.subscriptions,
  core.billing_customers, core.limit_overrides, core.plan_limits, core.plans;
