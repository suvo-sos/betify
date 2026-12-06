-- Wallet logins for Tiger Trade. One row per wallet address that has
-- connected via /login. first_seen / last_seen are unix ms timestamps.
CREATE TABLE IF NOT EXISTS wallet_logins (
  wallet_address TEXT PRIMARY KEY,
  wallet_name TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  login_count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_wallet_logins_last_seen ON wallet_logins (last_seen DESC);
