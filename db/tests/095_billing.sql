-- Subscriptions, the inbox for webhooks, warnings and the daily comparison with the payment provider.
SELECT test.ok(count(*) = 0, 'every plan that costs money is linked to a product')
FROM core.plans WHERE (provider_product_id IS NULL) <> (key = 'free');

BEGIN; SET LOCAL ROLE app_core; SELECT test.act_as('a') \g /dev/null
SELECT test.ok(app.find_org_by_billing_customer('stripe', 'cus_b') = test.id('b', 'org'), 'a billing customer resolves to its organization');
SELECT test.ok(app.find_org_by_billing_customer('stripe', 'cus_x') IS NULL, 'an unknown customer resolves to nothing');
SELECT test.ok(count(*) = 0, 'but its billing data stays hidden') FROM core.billing_customers WHERE org_id = test.id('b', 'org');
SELECT test.throws('SELECT app.request_billing_checks()', '42501', 'the application cannot start the daily comparison');
SELECT test.throws('INSERT INTO core.subscriptions (org_id, plan_key, status) VALUES (app.current_org_id(), ''enterprise'', ''trialing'')', '23505',
  'an organization has one live subscription', 'subscriptions_one_live');
SELECT test.lives('INSERT INTO core.usage_warnings (org_id, metric) VALUES (app.current_org_id(), ''storage_bytes''), (app.current_org_id(), ''storage_bytes'') ON CONFLICT DO NOTHING',
  'a second warning in the same month is ignored');
SELECT test.ok(count(*) = 1, 'and leaves one') FROM core.usage_warnings WHERE month > '2020-01-01';
SELECT test.throws('UPDATE core.usage_warnings SET month = month - 40', '42501', 'a warning cannot be moved');
SELECT test.throws(format('INSERT INTO core.usage_warnings (org_id, metric) VALUES (%L, ''storage_bytes'')', test.id('b', 'org')), '42501', 'nor written for another organization');
SELECT test.throws('DELETE FROM core.invoices', '42501', 'invoices cannot be deleted');
SELECT test.throws('DELETE FROM core.payments', '42501', 'payments cannot be deleted');
ROLLBACK;

BEGIN;
UPDATE core.subscriptions SET plan_changed_at = now() - interval '30 days';
UPDATE core.subscriptions SET seats = 7, current_period_end = now() + interval '30 days' WHERE org_id = test.id('a', 'org');
SELECT test.ok(plan_changed_at < now() - interval '29 days', 'more seats are not a change of plan') FROM core.subscriptions WHERE org_id = test.id('a', 'org');
UPDATE core.subscriptions SET status = 'past_due' WHERE org_id = test.id('a', 'org');
SELECT test.ok(plan_changed_at = now(), 'another status is') FROM core.subscriptions WHERE org_id = test.id('a', 'org');
UPDATE core.subscriptions SET plan_key = 'enterprise' WHERE org_id = test.id('b', 'org');
SELECT test.ok(plan_changed_at = now(), 'and so is another plan') FROM core.subscriptions WHERE org_id = test.id('b', 'org');
ROLLBACK;

-- Neither fixture has a subscription at the provider.
BEGIN; DELETE FROM core.outbox_events; SET LOCAL ROLE app_system;
SELECT test.ok(sum(app.request_billing_checks(hour)) = 0, 'plans granted by hand need no comparison') FROM generate_series(0, 23) AS hour;
RESET ROLE;
UPDATE core.subscriptions SET provider_subscription_id = 'sub_a' WHERE org_id = test.id('a', 'org');
UPDATE core.billing_customers SET checkout_started_at = now() - interval '2 days' WHERE org_id = test.id('b', 'org');
SET LOCAL ROLE app_system;
SELECT test.ok(sum(app.request_billing_checks(hour)) = 25, 'live subscriptions are compared once a day, recent purchases every hour') FROM generate_series(0, 23) AS hour;
SELECT test.ok(bool_and(type = 'billing.check_due' AND aggregate_id = org_id) AND count(*) FILTER (WHERE org_id = test.id('a', 'org')) = 1,
  'through one event for each organization') FROM core.outbox_events;
RESET ROLE;
UPDATE core.subscriptions SET status = 'cancelled', cancelled_at = now() WHERE org_id = test.id('a', 'org');
UPDATE core.billing_customers SET checkout_started_at = now() - interval '4 days';
SET LOCAL ROLE app_system;
SELECT test.ok(sum(app.request_billing_checks(hour)) = 0, 'ended subscriptions and old purchases are not') FROM generate_series(0, 23) AS hour;
SELECT test.throws('SELECT app.find_org_by_billing_customer(''stripe'', ''cus_a'')', '42501', 'jobs no longer need to look up customers');
SELECT test.throws('SELECT * FROM core.subscriptions', '42501', 'and still cannot read subscriptions');
ROLLBACK;
