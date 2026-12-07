-- Upcoming markets: a market a user proposed and the Verify agent
-- approved, listed in D1 BEFORE it goes on-chain. The market only
-- becomes a real on-chain market when its creator opens it at/after
-- the start time (the open step flips the row to status 'live' with
-- the real PDA). status 'upcoming' needs no column change: status is
-- plain TEXT (0009), it already holds 'live'/'rejected'.
--   start_time         = when trading may open (unix ms)
--   resolution_criteria = what exactly makes the market YES
--   resolution_source   = the credible source that decides the outcome
--   verifier_approved / verifier_reason = the Verify agent's verdict
--     at listing time (the gatekeeper_* columns stay for the Belief
--     create path, which still uses the gatekeeper).
ALTER TABLE prediction_markets ADD COLUMN start_time INTEGER;
ALTER TABLE prediction_markets ADD COLUMN resolution_criteria TEXT;
ALTER TABLE prediction_markets ADD COLUMN resolution_source TEXT;
ALTER TABLE prediction_markets ADD COLUMN verifier_approved INTEGER;
ALTER TABLE prediction_markets ADD COLUMN verifier_reason TEXT;
