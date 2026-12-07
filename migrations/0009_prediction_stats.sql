-- Complete storage for everything prediction-related.
-- Room stats: per-market bettor count, volume, per-side totals,
-- first/last bet — derived from prediction_bets, updated on every
-- bet POST (the bets table stays the source of truth; stats are a
-- read-friendly rollup so a room's "how many people, how much" is one
-- row, not an aggregate query).
-- Gatekeeper record: what the gatekeeper AI decided when the room was
-- created (approved or rejected + reason), and a status flag so
-- gatekeeper-rejected rows (never on-chain) are distinguishable.
-- Agent workflow log: every agent step for a market — gatekeeper at
-- creation, resolver at expiry, payouts after the verdict — so the
-- whole agent workflow for a room can be read back from one table.

CREATE TABLE IF NOT EXISTS prediction_market_stats (
  market_id TEXT PRIMARY KEY,
  bettors INTEGER NOT NULL DEFAULT 0,
  bet_count INTEGER NOT NULL DEFAULT 0,
  total_volume_usdc REAL NOT NULL DEFAULT 0,
  yes_amount_usdc REAL NOT NULL DEFAULT 0,
  no_amount_usdc REAL NOT NULL DEFAULT 0,
  yes_shares REAL NOT NULL DEFAULT 0,
  no_shares REAL NOT NULL DEFAULT 0,
  first_bet_at INTEGER,
  last_bet_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- Gatekeeper record + status on the markets table.
ALTER TABLE prediction_markets ADD COLUMN gatekeeper_approved INTEGER;
ALTER TABLE prediction_markets ADD COLUMN gatekeeper_reason TEXT;
ALTER TABLE prediction_markets ADD COLUMN status TEXT NOT NULL DEFAULT 'live';

CREATE TABLE IF NOT EXISTS prediction_agent_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prediction_agent_events_market_created
  ON prediction_agent_events (market_id, created_at);
