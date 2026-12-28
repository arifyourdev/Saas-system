-- migrate:up

-- A plan is a product at the payment provider, under the same ID in test and live mode. Prices come and go
-- there; the product stays, so an old subscription can always be matched to its plan.
ALTER TABLE core.plans RENAME COLUMN provider_price_id TO provider_product_id;
ALTER TABLE core.plans RENAME CONSTRAINT plans_provider_price_id_key TO plans_provider_product_id_key;
UPDATE core.plans SET provider_product_id = 'plan_' || key WHERE key <> 'free';

ALTER TABLE core.billing_customers
  ADD COLUMN checkout_started_at timestamptz,
  ADD COLUMN synced_at timestamptz;
COMMENT ON COLUMN core.billing_customers.checkout_started_at IS
  'For a few days after this, the check for lost webhooks looks for a purchase whose webhook never arrived.';
COMMENT ON COLUMN core.billing_customers.synced_at IS
  'When we last asked the provider for the present state. The answer to an earlier question is ignored.';

ALTER TABLE core.subscriptions
  DROP COLUMN provider_updated_at,
  ADD COLUMN self_service boolean NOT NULL DEFAULT false,
  ADD COLUMN billing_interval text CHECK (billing_interval IN ('month', 'year')),
  ADD COLUMN currency text CHECK (currency ~ '^[a-z]{3}$'),
  ADD COLUMN unit_amount_minor bigint CHECK (unit_amount_minor >= 0),
  ADD COLUMN trial_reminded_at timestamptz,
  ADD COLUMN plan_changed_at timestamptz NOT NULL DEFAULT now();
COMMENT ON TABLE core.subscriptions IS
  'Subscription history, with at most one live row. Without one the Free plan applies. A row without a provider ID was granted by hand.';
COMMENT ON COLUMN core.subscriptions.self_service IS
  'Bought in the product: seats follow the members, and the owner may change it. False if arranged by hand.';
COMMENT ON COLUMN core.subscriptions.unit_amount_minor IS 'Price of one seat for one interval, as this customer pays it.';
COMMENT ON COLUMN core.subscriptions.plan_changed_at IS
  'Last change of plan or status. Unlike updated_at, it does not move with every new member.';

CREATE FUNCTION app.note_plan_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$ BEGIN NEW.plan_changed_at := now(); RETURN NEW; END $$;
CREATE TRIGGER note_plan_change BEFORE UPDATE ON core.subscriptions FOR EACH ROW
  WHEN ((OLD.plan_key, OLD.status) IS DISTINCT FROM (NEW.plan_key, NEW.status)) EXECUTE FUNCTION app.note_plan_change();

-- Same as before, except that the seven quiet days now follow a change of plan or status. A company that hires
-- every week would otherwise keep its audit log for ever.
SET LOCAL ROLE saas_maintenance;
CREATE OR REPLACE FUNCTION app.delete_expired_audit_logs(p_batch int DEFAULT 5000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE org record; n int; total int := 0;
BEGIN
  FOR org IN
    SELECT o.id, l.max_value AS days FROM core.organizations o
    CROSS JOIN LATERAL app.effective_limits(o.id) l
    WHERE l.metric = 'audit_retention_days' AND l.max_value IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM core.subscriptions s
                      WHERE s.org_id = o.id AND s.plan_changed_at > now() - interval '7 days')
  LOOP
    DELETE FROM core.audit_logs a WHERE (a.org_id, a.id, a.occurred_at) IN (
      SELECT x.org_id, x.id, x.occurred_at FROM core.audit_logs x
      WHERE x.org_id = org.id AND x.occurred_at < now() - make_interval(days => org.days::int)
      LIMIT p_batch - total);
    GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    EXIT WHEN total >= p_batch;
  END LOOP;
  RETURN total;
END $$;
RESET ROLE;

-- Drafts are never copied, so every invoice has a date to sort by.
ALTER TABLE core.invoices
  ALTER COLUMN issued_at SET NOT NULL,
  ADD COLUMN synced_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE core.payments ADD COLUMN synced_at timestamptz NOT NULL DEFAULT now();
COMMENT ON COLUMN core.invoices.synced_at IS 'When we asked the provider. An older answer never replaces a newer one.';
COMMENT ON COLUMN core.payments.synced_at IS 'When we asked the provider. An older answer never replaces a newer one.';

-- Webhooks only tell us to look. What they carry includes names and addresses and is never used, so it is not
-- kept. Delivery and retries are the work of the outbox.
DROP TABLE core.webhook_events;
CREATE TABLE core.webhook_events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id)
);
COMMENT ON TABLE core.webhook_events IS 'Verified webhooks of the last 30 days, so that one delivered twice counts once.';
GRANT INSERT ON core.webhook_events TO app_core;
GRANT SELECT, DELETE ON core.webhook_events TO app_system;

CREATE TABLE core.usage_warnings (
  org_id uuid NOT NULL REFERENCES core.organizations ON DELETE CASCADE,
  metric text NOT NULL CHECK (metric IN ('storage_bytes', 'ai_credits_per_month')),
  month date NOT NULL DEFAULT date_trunc('month', now() AT TIME ZONE 'UTC')::date,
  warned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, metric, month)
);
COMMENT ON TABLE core.usage_warnings IS 'Warnings that 80% of a limit is used. At most one a month for each limit.';
SELECT app.protect_tenant_table('core.usage_warnings', 'app_core');
GRANT SELECT, INSERT ON core.usage_warnings TO app_core;

-- The API now asks this while it receives a webhook. It takes an ID that only the provider and we know.
SET LOCAL ROLE saas_definer;
REVOKE EXECUTE ON FUNCTION app.find_org_by_billing_customer(text, text) FROM app_system;
GRANT EXECUTE ON FUNCTION app.find_org_by_billing_customer(text, text) TO app_core;

SET LOCAL ROLE saas_maintenance;
-- Asks the worker to compare us with the provider, in case a webhook was lost. Returns for how many organizations.
-- Runs every hour. Someone who may be waiting for their purchase is checked each time, everyone else once a day,
-- because the provider allows only a few requests a second.
CREATE FUNCTION app.request_billing_checks(p_hour int DEFAULT extract(hour FROM now() AT TIME ZONE 'UTC')::int)
RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH asked AS (
    INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload)
      SELECT c.org_id, 'billing.check_due', c.org_id, '{}' FROM core.billing_customers c
      WHERE c.checkout_started_at > now() - interval '3 days'
        OR ((hashtext(c.org_id::text) & 2147483647) % 24 = p_hour AND EXISTS (
          SELECT 1 FROM core.subscriptions s
          WHERE s.org_id = c.org_id AND s.provider_subscription_id IS NOT NULL AND s.status <> 'cancelled'))
      RETURNING 1
  )
  SELECT count(*)::int FROM asked
$$;
REVOKE ALL ON FUNCTION app.request_billing_checks(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_billing_checks(int) TO app_system;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE saas_maintenance;
DROP FUNCTION app.request_billing_checks;
CREATE OR REPLACE FUNCTION app.delete_expired_audit_logs(p_batch int DEFAULT 5000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE org record; n int; total int := 0;
BEGIN
  FOR org IN
    SELECT o.id, l.max_value AS days FROM core.organizations o
    CROSS JOIN LATERAL app.effective_limits(o.id) l
    WHERE l.metric = 'audit_retention_days' AND l.max_value IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM core.subscriptions s
                      WHERE s.org_id = o.id AND s.updated_at > now() - interval '7 days')
  LOOP
    DELETE FROM core.audit_logs a WHERE (a.org_id, a.id, a.occurred_at) IN (
      SELECT x.org_id, x.id, x.occurred_at FROM core.audit_logs x
      WHERE x.org_id = org.id AND x.occurred_at < now() - make_interval(days => org.days::int)
      LIMIT p_batch - total);
    GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    EXIT WHEN total >= p_batch;
  END LOOP;
  RETURN total;
END $$;
SET LOCAL ROLE saas_definer;
REVOKE EXECUTE ON FUNCTION app.find_org_by_billing_customer(text, text) FROM app_core;
GRANT EXECUTE ON FUNCTION app.find_org_by_billing_customer(text, text) TO app_system;
RESET ROLE;
DROP TABLE core.usage_warnings, core.webhook_events;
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
GRANT INSERT ON core.webhook_events TO app_core;
GRANT SELECT, UPDATE, DELETE ON core.webhook_events TO app_system;
ALTER TABLE core.payments DROP COLUMN synced_at;
ALTER TABLE core.invoices DROP COLUMN synced_at, ALTER COLUMN issued_at DROP NOT NULL;
DROP TRIGGER note_plan_change ON core.subscriptions;
DROP FUNCTION app.note_plan_change;
ALTER TABLE core.subscriptions
  DROP COLUMN self_service, DROP COLUMN billing_interval, DROP COLUMN currency, DROP COLUMN unit_amount_minor,
  DROP COLUMN trial_reminded_at, DROP COLUMN plan_changed_at,
  ADD COLUMN provider_updated_at timestamptz;
COMMENT ON TABLE core.subscriptions IS 'Subscription history, with at most one live row. Free organizations have one without a provider ID.';
COMMENT ON COLUMN core.subscriptions.provider_updated_at IS 'Webhooks can arrive out of order. An update older than this is ignored.';
ALTER TABLE core.billing_customers DROP COLUMN checkout_started_at, DROP COLUMN synced_at;
UPDATE core.plans SET provider_product_id = NULL;
ALTER TABLE core.plans RENAME CONSTRAINT plans_provider_product_id_key TO plans_provider_price_id_key;
ALTER TABLE core.plans RENAME COLUMN provider_product_id TO provider_price_id;
