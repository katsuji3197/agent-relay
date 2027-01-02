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

describe("migration 0004", () => {
  it("adds maid tables without changing existing relay rows", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-relay-0004-"));
    const db = join(dir, "relay.sqlite");

    try {
      applyMigration(db, "0001_init.sql");
      applyMigration(db, "0002_per_room_cursors.sql");
      applyMigration(db, "0003_loop_guard_default_10.sql");

      sqlite(
        db,
        `
        INSERT INTO rooms (id, name, loop_guard_limit)
        VALUES ('r1', 'general', 10);
        INSERT INTO agents (id, name, token_hash)
        VALUES ('a1', 'alpha', 'hash-alpha');
        `,
      );

      applyMigration(db, "0004_maid.sql");

      expect(sqlite(db, "SELECT name FROM rooms;")).toBe("general");
      expect(sqlite(db, "SELECT name FROM agents;")).toBe("alpha");
      expect(sqlite(db, "SELECT value FROM maid_config WHERE key = 'enabled';")).toBe(
        "1",
      );
      sqlite(
        db,
        `
        INSERT INTO maid_turns (
          id, channel_id, trigger_message_id, event, status, expires_at
        ) VALUES ('t1', 'c1', 'm1', 'direct', 'pending', '2099-01-01');
        `,
      );
      expect(() =>
        execFileSync("sqlite3", ["-bail", db], {
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
          input: `PRAGMA foreign_keys = ON;
          INSERT INTO maid_turns (
            id, channel_id, trigger_message_id, event, status, expires_at
          ) VALUES ('t2', 'c1', 'm1', 'ambient', 'pending', '2099-01-01');
          `,
        }),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
