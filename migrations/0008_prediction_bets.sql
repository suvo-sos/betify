-- Payout system for Betify prediction markets.
-- Every bet is recorded in prediction_bets when a swap succeeds.
-- After the agent declares a winner, the scheduled agent-cron Worker
-- computes one prediction_payouts row per winning bettor (payout = their
-- winning-side shares; each winning token is worth 1 mUSDC) and the app
-- shows it in "Your winnings" with a Claim button.
-- pm-AMM is claim-based: the app cannot push money to winners. A winner
-- calls send.claimWinnings(marketPda) themselves; the app only records
-- the payout and marks it claimed afterwards.
-- Losing-side bettors get NO payout row (they won 0). Cancelled markets
-- get no payouts at all (cancel = refund everyone off-chain).

CREATE TABLE IF NOT EXISTS prediction_bets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id TEXT NOT NULL,
  user TEXT NOT NULL,
  side TEXT NOT NULL,
  amount_usdc REAL NOT NULL,
  shares REAL NOT NULL,
  tx_sig TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prediction_bets_market_user
  ON prediction_bets (market_id, user);
CREATE INDEX IF NOT EXISTS idx_prediction_bets_user_created
  ON prediction_bets (user, created_at);

CREATE TABLE IF NOT EXISTS prediction_payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id TEXT NOT NULL,
  user TEXT NOT NULL,
  side TEXT NOT NULL,
  shares REAL NOT NULL,
  payout_usdc REAL NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_prediction_payouts_unique
  ON prediction_payouts (market_id, user, side);
CREATE INDEX IF NOT EXISTS idx_prediction_payouts_user_claimed
  ON prediction_payouts (user, claimed);
