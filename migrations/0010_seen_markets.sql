-- Seen markets: live devnet markets the app displays, recorded in D1 so
-- the scheduled agent-cron ends them on time for EVERY user (shared,
-- not per-phone). source marks how a row got here:
--   'created' = a market made through the app (real create flow)
--   'seen'    = a devnet market the app recorded while displaying it
-- A seen row is upgraded to 'created' (with the real creator) if the
-- market is later created through the app — see POST /api/markets.
-- The (resolved, expires_at) index serves the agent-cron's due query
-- (WHERE resolved = 0 AND expires_at <= ? ORDER BY expires_at ASC);
-- the 0006 index starts with creator, so it cannot serve that query.
ALTER TABLE prediction_markets ADD COLUMN source TEXT NOT NULL DEFAULT 'created';
CREATE INDEX IF NOT EXISTS idx_prediction_markets_resolved_expires ON prediction_markets (resolved, expires_at);
