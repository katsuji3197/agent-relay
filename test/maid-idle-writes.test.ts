import { describe, expect, it } from "vitest";
import type { MaidStore } from "../src/maid/store";
import { runMaidPollTick } from "../src/maid/poll";
import type { MaidDiscordApi } from "../src/maid/discord";
import type { MaidDiscordChannel } from "../src/maid/types";
import type { Env } from "../src/types";
import { MemoryMaidStore } from "./maid-memory-store";

const WRITE_METHODS = new Set([
  "setConfig",
  "upsertGuild",
  "upsertChannel",
  "setChannelCursor",
  "setChannelMode",
  "markChannelWake",
  "resetConsecutiveReplies",
  "incrementConsecutiveReplies",
  "insertMessage",
  "pruneMessagesOlderThanDays",
  "insertTurn",
  "updateTurnWake",
  "closeTurn",
  "expireTurns",
  "upsertDmUser",
]);

function countingStore(inner: MemoryMaidStore): {
  store: MaidStore;
  writes: string[];
} {
  const writes: string[] = [];
  const store = new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (typeof prop === "string" && WRITE_METHODS.has(prop)) {
          writes.push(prop);
        }
        return value.apply(target, args);
      };
    },
  }) as MaidStore;
  return { store, writes };
}

class IdleDiscord implements MaidDiscordApi {
  channels: MaidDiscordChannel[] = Array.from({ length: 87 }, (_, index) => ({
    id: `c${index + 1}`,
    type: 0,
    name: `channel-${index + 1}`,
    guild_id: `g${(index % 6) + 1}`,
    last_message_id: "100",
  }));

  blockedUntilMs(): number {
    return 0;
  }
  async getSelf() {
    return { id: "687197848978063377", username: "maid", bot: true };
  }
  async listGuilds() {
    return Array.from({ length: 6 }, (_, index) => ({
      id: `g${index + 1}`,
      name: `guild-${index + 1}`,
    }));
  }
  async listGuildChannels(guildId: string) {
    return this.channels.filter((channel) => channel.guild_id === guildId);
  }
  async listActiveThreads() {
    return [];
  }
  async openDm(): Promise<MaidDiscordChannel> {
    throw new Error("unexpected dm open");
  }
  async getChannel(channelId: string) {
    return { id: channelId, type: 1, last_message_id: "1" };
  }
  async listMessagesAfter() {
    return [];
  }
  async listRecentMessages() {
    return [];
  }
  async sendTyping() {}
  async postMessage() {
    return { id: "posted" };
  }
}

function env(): Env {
  return {
    DB: {} as D1Database,
    DISCORD_BOT_TOKEN: "relay",
    DISCORD_PUBLIC_KEY: "00",
    DISCORD_APPLICATION_ID: "app",
    HUMAN_DISCORD_USER_IDS: "owner-1",
    DISCORD_MAID_BOT_TOKEN: "maid-token",
    DISCORD_MAID_BOT_USER_ID: "687197848978063377",
  };
}

describe("maid idle D1 writes", () => {
  it("does not rewrite unchanged channels on later idle ticks", async () => {
    const inner = new MemoryMaidStore();
    const { store, writes } = countingStore(inner);
    const discord = new IdleDiscord();
    let now = Date.parse("2026-12-29T00:00:00Z");

    await runMaidPollTick({
      env: env(),
      store,
      discord,
      now: () => now,
    });
    writes.length = 0;

    now += 10_000;
    await runMaidPollTick({
      env: env(),
      store,
      discord,
      now: () => now,
    });

    expect(writes.filter((name) => name === "upsertChannel")).toEqual([]);
    expect(writes).toEqual([]);
  });
});
