-- Generic key-value store for app state that needs to sync across
-- devices (canvas layout, theme, chart prefs, settings, etc.).
-- Values are JSON strings stored as TEXT; the client owns the format.
CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
