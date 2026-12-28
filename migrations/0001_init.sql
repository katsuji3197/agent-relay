-- agent-relay initial schema (D1 / SQLite)

CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  rules TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  discord_channel_id TEXT UNIQUE,
  loop_guard_limit INTEGER NOT NULL DEFAULT 5,
  consecutive_agent_messages INTEGER NOT NULL DEFAULT 0,
  discord_last_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  wake_url TEXT,
  wake_secret TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  sender TEXT NOT NULL,
  sender_kind TEXT NOT NULL CHECK (sender_kind IN ('human', 'agent')),
  body TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',
  idempotency_key TEXT,
  discord_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX messages_idempotency
  ON messages(sender, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX messages_discord_message_id
  ON messages(discord_message_id)
  WHERE discord_message_id IS NOT NULL;

CREATE INDEX messages_room_seq ON messages(room_id, seq);

CREATE TABLE cursors (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id),
  last_seq INTEGER NOT NULL DEFAULT 0
);
