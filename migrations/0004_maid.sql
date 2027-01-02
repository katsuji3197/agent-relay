-- Maid Discord conversation: guild/channel cursors, turns, message log, DM users.
-- Does not modify tables from 0001-0003.

CREATE TABLE maid_guilds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE maid_channels (
  id TEXT PRIMARY KEY,
  guild_id TEXT,
  name TEXT NOT NULL DEFAULT '',
  is_dm INTEGER NOT NULL DEFAULT 0,
  is_thread INTEGER NOT NULL DEFAULT 0,
  last_message_id TEXT,
  mode TEXT NOT NULL DEFAULT 'on' CHECK (mode IN ('on', 'off')),
  cooldown_ms INTEGER,
  last_wake_at TEXT,
  consecutive_maid_replies INTEGER NOT NULL DEFAULT 0,
  last_human_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX maid_channels_guild ON maid_channels(guild_id);

CREATE TABLE maid_turns (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  guild_id TEXT,
  trigger_message_id TEXT NOT NULL UNIQUE,
  event TEXT NOT NULL CHECK (event IN ('direct', 'ambient')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'replied', 'skipped', 'expired')),
  wake_ok INTEGER,
  wake_status INTEGER,
  wake_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE INDEX maid_turns_channel_status ON maid_turns(channel_id, status);
CREATE INDEX maid_turns_expires ON maid_turns(status, expires_at);

CREATE TABLE maid_messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  guild_id TEXT,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  is_bot INTEGER NOT NULL DEFAULT 0,
  is_owner INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL DEFAULT '',
  reply_to TEXT,
  created_at TEXT NOT NULL,
  logged_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX maid_messages_channel_created ON maid_messages(channel_id, created_at);

CREATE TABLE maid_dm_users (
  user_id TEXT PRIMARY KEY,
  channel_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE maid_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO maid_config (key, value) VALUES
  ('enabled', '1'),
  ('ambient_cooldown_ms', '180000'),
  ('hourly_wake_cap', '30'),
  ('consecutive_reply_limit', '3'),
  ('turn_ttl_ms', '900000');
