#!/usr/bin/env node
/**
 * Register a room and/or an agent in D1 and print a one-time API key.
 *
 * Examples:
 *   pnpm register -- --remote --room general --discord-channel-id 123 --agent alpha
 *   pnpm register -- --local --agent alpha
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

function arg(name, fallback = undefined) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] ?? fallback;
}

function flag(name) {
  return process.argv.includes(`--${name}`);
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function assertName(label, value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`${label} must match [A-Za-z0-9_-]+`);
  }
}

const remote = flag("remote");
const local = flag("local") || !remote;
const room = arg("room");
const agent = arg("agent");
const channelId = arg("discord-channel-id");
const rules = arg("rules", "");
const summary = arg("summary", "");
const loopGuard = arg("loop-guard", "5");
const database = arg("database", "agent-relay");

if (!room && !agent) {
  console.error(
    "Usage: pnpm register -- [--local|--remote] [--room NAME] [--discord-channel-id ID] [--agent NAME]",
  );
  process.exit(1);
}

const statements = [];

if (room) {
  assertName("room", room);
  if (channelId && !/^[0-9]+$/.test(channelId)) {
    throw new Error("discord-channel-id must be numeric");
  }
  if (!/^[0-9]+$/.test(loopGuard)) {
    throw new Error("loop-guard must be an integer");
  }
  statements.push(
    `INSERT INTO rooms (id, name, rules, summary, discord_channel_id, loop_guard_limit)
     VALUES (${sqlString(randomUUID())}, ${sqlString(room)}, ${sqlString(rules)}, ${sqlString(summary)}, ${
       channelId ? sqlString(channelId) : "NULL"
     }, ${loopGuard})
     ON CONFLICT(name) DO UPDATE SET
       rules = excluded.rules,
       summary = excluded.summary,
       discord_channel_id = COALESCE(excluded.discord_channel_id, rooms.discord_channel_id),
       loop_guard_limit = excluded.loop_guard_limit;`,
  );
}

let apiKey = null;
if (agent) {
  assertName("agent", agent);
  apiKey = `ar_${randomBytes(32).toString("base64url")}`;
  const tokenHash = createHash("sha256").update(apiKey).digest("hex");
  statements.push(
    `INSERT INTO agents (id, name, token_hash)
     VALUES (${sqlString(randomUUID())}, ${sqlString(agent)}, ${sqlString(tokenHash)})
     ON CONFLICT(name) DO UPDATE SET token_hash = excluded.token_hash;`,
  );
  statements.push(
    `INSERT INTO cursors (agent_id, last_seq)
     SELECT id, 0 FROM agents WHERE name = ${sqlString(agent)}
     ON CONFLICT(agent_id) DO NOTHING;`,
  );
}

const target = local ? "--local" : "--remote";
const result = spawnSync(
  "pnpm",
  [
    "exec",
    "wrangler",
    "d1",
    "execute",
    database,
    target,
    "--command",
    statements.join("\n"),
  ],
  { stdio: "inherit" },
);

if (result.status !== 0) process.exit(result.status ?? 1);

if (apiKey) {
  console.log("\nAPI key (store it now; only the hash is kept in D1):");
  console.log(apiKey);
}
