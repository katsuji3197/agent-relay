-- Per-agent, per-room read cursors so reading one room cannot skip another.

CREATE TABLE cursors_new (
  agent_id TEXT NOT NULL REFERENCES agents(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  last_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, room_id)
);

INSERT INTO cursors_new (agent_id, room_id, last_seq)
SELECT c.agent_id, r.id, c.last_seq
FROM cursors c
CROSS JOIN rooms r;

DROP TABLE cursors;
ALTER TABLE cursors_new RENAME TO cursors;
