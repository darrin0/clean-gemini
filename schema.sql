-- Optional Cloudflare D1 schema for Clean Gemini
-- Enables centralized Parent Settings and Server-Side Chat Audit Logs across devices.
-- Run with: wrangler d1 execute clean-gemini-db --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS parent_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_audit_log (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  device_label TEXT DEFAULT '',
  prompt_text TEXT NOT NULL,
  response_text TEXT NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0,
  block_stage TEXT DEFAULT '',
  block_category TEXT DEFAULT '',
  block_reason TEXT DEFAULT '',
  age_preset TEXT DEFAULT 'strict_under_10'
);

CREATE INDEX IF NOT EXISTS idx_audit_created_at ON chat_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_blocked ON chat_audit_log (blocked, created_at DESC);
