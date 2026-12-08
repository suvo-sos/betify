-- Market category: which shelf a market sits on (Crypto, Macro,
-- Politics, Tech, Culture). Powers the category filter chips on
-- Predictions, like Opinion's category browse. NULL means
-- uncategorized (older rows); the UI treats NULL as "Crypto" only
-- for display fallback — the filter itself matches the stored value.
ALTER TABLE prediction_markets ADD COLUMN category TEXT;
