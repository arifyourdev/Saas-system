-- migrate:up

-- The assistant uses OpenAI. Prices for a million tokens: https://developers.openai.com/api/docs/pricing
INSERT INTO ai.model_prices (model, effective_from, input_micros_per_mtok, output_micros_per_mtok,
  cache_read_micros_per_mtok, cache_write_micros_per_mtok) VALUES
  ('gpt-6.3-astra', '2026-12-01', 8000000, 40000000, 400000, 10000000),
  ('gpt-6.2-sol', '2026-12-01', 2000000, 10000000, 100000, 2500000),
  ('gpt-6.1-terra', '2026-12-01', 1000000, 5000000, 50000, 1250000),
  ('gpt-6-luna', '2026-12-01', 100000, 500000, 10000, 125000),
  ('text-embedding-3-large', '2026-12-01', 130000, 0, 0, 0);

-- migrate:down

DELETE FROM ai.model_prices WHERE model LIKE 'gpt-%' OR model = 'text-embedding-3-large';
