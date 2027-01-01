-- migrate:up

-- The first numbers were guesses and too low: a person at work causes about 30 requests a minute, because an open board is
-- read again whenever a colleague changes something on it. These leave room for half of all seats at work at once, and for
-- all five of a Free organization at four times that. They only stop programs that ask far too often.
UPDATE core.plan_limits AS l SET max_value = n.after
FROM (VALUES ('free', 120, 600), ('pro', 600, 3000), ('enterprise', 3000, 12000)) AS n (plan_key, before, after)
WHERE l.plan_key = n.plan_key AND l.metric = 'api_requests_per_minute' AND l.max_value = n.before;

-- migrate:down
UPDATE core.plan_limits AS l SET max_value = n.before
FROM (VALUES ('free', 120, 600), ('pro', 600, 3000), ('enterprise', 3000, 12000)) AS n (plan_key, before, after)
WHERE l.plan_key = n.plan_key AND l.metric = 'api_requests_per_minute' AND l.max_value = n.after;
