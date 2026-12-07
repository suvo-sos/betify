-- Prediction markets created in Betify, so expired markets can be found
-- even when they ended before the page loads (fetchLiveMarkets only
-- returns live ones). market_id is the on-chain market PDA (base58) —
-- it is the key every on-chain call needs (resolveMarket, fetchMarkets)
-- and createMarket returns it directly as marketPda. created_at /
-- expires_at / resolved_at are unix ms timestamps.
CREATE TABLE IF NOT EXISTS prediction_markets (
  market_id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  creator TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  verdict TEXT,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_prediction_markets_creator_expired ON prediction_markets (creator, resolved, expires_at);
