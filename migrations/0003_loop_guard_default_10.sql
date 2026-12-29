-- Raise the loop-guard default from 5 to 10 without dropping rooms, agents,
-- messages, or cursors. Rebuild rooms so new inserts also default to 10.
-- Existing rooms that still use the old default of 5 are updated; custom
-- limits other than 5 are preserved.

PRAGMA defer_foreign_keys = true;

CREATE TABLE rooms_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  rules TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  discord_channel_id TEXT UNIQUE,
  loop_guard_limit INTEGER NOT NULL DEFAULT 10,
  consecutive_agent_messages INTEGER NOT NULL DEFAULT 0,
  discord_last_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO rooms_new (
  id,
  name,
  rules,
  summary,
  discord_channel_id,
  loop_guard_limit,
  consecutive_agent_messages,
  discord_last_message_id,
  created_at
)
SELECT
  id,
  name,
  rules,
  summary,
  discord_channel_id,
  CASE WHEN loop_guard_limit = 5 THEN 10 ELSE loop_guard_limit END,
  consecutive_agent_messages,
  discord_last_message_id,
  created_at
FROM rooms;

DROP TABLE rooms;
ALTER TABLE rooms_new RENAME TO rooms;
