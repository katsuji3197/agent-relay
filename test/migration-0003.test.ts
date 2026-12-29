import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function sqlite(db: string, sql: string): string {
  return execFileSync("sqlite3", ["-bail", db], {
    encoding: "utf8",
    input: `PRAGMA foreign_keys = ON;\n${sql}\n`,
  }).trim();
}

function applyMigration(db: string, name: string): void {
  sqlite(db, readFileSync(join(root, "migrations", name), "utf8"));
}

describe("migration 0003", () => {
  it("updates rooms on the old default of 5 and keeps related rows", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-relay-0003-"));
    const db = join(dir, "relay.sqlite");

    try {
      applyMigration(db, "0001_init.sql");
      applyMigration(db, "0002_per_room_cursors.sql");

      sqlite(
        db,
        `
        INSERT INTO rooms (id, name, loop_guard_limit, consecutive_agent_messages)
        VALUES ('r1', 'general', 5, 4), ('r2', 'custom', 7, 1);
        INSERT INTO agents (id, name, token_hash)
        VALUES ('a1', 'alpha', 'hash-alpha');
        INSERT INTO messages (room_id, sender, sender_kind, body)
        VALUES ('r1', 'alpha', 'agent', 'hello');
        INSERT INTO cursors (agent_id, room_id, last_seq)
        VALUES ('a1', 'r1', 1);
        `,
      );

      applyMigration(db, "0003_loop_guard_default_10.sql");

      expect(
        sqlite(
          db,
          "SELECT name || ':' || loop_guard_limit || ':' || consecutive_agent_messages FROM rooms ORDER BY name;",
        ),
      ).toBe("custom:7:1\ngeneral:10:4");
      expect(sqlite(db, "SELECT COUNT(*) FROM rooms;")).toBe("2");
      expect(sqlite(db, "SELECT COUNT(*) FROM agents;")).toBe("1");
      expect(sqlite(db, "SELECT body FROM messages;")).toBe("hello");
      expect(sqlite(db, "SELECT last_seq FROM cursors;")).toBe("1");
      expect(sqlite(db, "PRAGMA foreign_key_check;")).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
