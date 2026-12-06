-- App error reports: client-side errors are posted here so they can be
-- fixed. One row per distinct error (fingerprint); repeats increment
-- count and bump last_seen instead of creating new rows.
CREATE TABLE IF NOT EXISTS error_reports (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  message TEXT NOT NULL,
  stack TEXT,
  url TEXT,
  user_agent TEXT,
  source TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_error_reports_last_seen ON error_reports(last_seen);
CREATE INDEX IF NOT EXISTS idx_error_reports_resolved ON error_reports(resolved);
