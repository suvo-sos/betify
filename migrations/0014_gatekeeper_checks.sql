-- 0014: store the Verifier's 5 checks on each market, so the detail
-- page can show the full agent process (not just the final verdict).
-- The Resolver's 5 checks already live in run_trace (as "check"
-- steps); the Verifier's checks were only ever returned to the
-- browser and never persisted. JSON array of
-- { id, name, passed, reason }, capped by the API on write.
ALTER TABLE prediction_markets ADD COLUMN gatekeeper_checks TEXT;
