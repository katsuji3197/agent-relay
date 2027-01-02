import { describe, expect, it } from "vitest";
import type { MaidDiscordApi } from "../src/maid/discord";
import { runMaidPollTick } from "../src/maid/poll";
import type {
  MaidDiscordChannel,
  MaidDiscordMessage,
  MaidWakePayload,
} from "../src/maid/types";
import type { Env } from "../src/types";
import { MemoryMaidStore } from "./maid-memory-store";

const MAID = "687197848978063377";

class FakeDiscord implements MaidDiscordApi {
  guilds = [{ id: "g1", name: "home" }];
  channels: MaidDiscordChannel[] = [
    {
      id: "c1",
      type: 0,
      name: "general",
      guild_id: "g1",
      last_message_id: "100",
    },
  ];
  threads: MaidDiscordChannel[] = [];
  messages = new Map<string, MaidDiscordMessage[]>();
  dms = new Map<string, MaidDiscordChannel>();
  typing: string[] = [];
  posted: Array<{ channelId: string; content: string }> = [];

  blockedUntilMs(): number {
    return 0;
  }
  async getSelf() {
    return { id: MAID, username: "maid", bot: true };
  }
  async listGuilds() {
    return this.guilds;
  }
  async listGuildChannels() {
    return this.channels;
  }
  async listActiveThreads() {
    return this.threads;
  }
  async openDm(userId: string) {
    const existing = this.dms.get(userId);
    if (existing) return existing;
    const channel = {
      id: `dm-${userId}`,
      type: 1,
      last_message_id: "1",
    };
    this.dms.set(userId, channel);
    return channel;
  }
  async getChannel(channelId: string) {
    return (
      this.channels.find((channel) => channel.id === channelId) ?? {
        id: channelId,
        type: 1,
        last_message_id: "1",
      }
    );
  }
  async listMessagesAfter(channelId: string, afterId: string) {
    return (this.messages.get(channelId) ?? []).filter(
      (message) => BigInt(message.id) > BigInt(afterId),
    );
  }
  async listRecentMessages(channelId: string) {
    return this.messages.get(channelId) ?? [];
  }
  async sendTyping(channelId: string) {
    this.typing.push(channelId);
  }
  async postMessage(channelId: string, payload: { content: string }) {
    this.posted.push({ channelId, content: payload.content });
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
    DISCORD_MAID_BOT_USER_ID: MAID,
    MAID_WAKE_URL: "https://brain.example/wake",
    MAID_WAKE_SECRET: "wake-secret",
    MAID_PUBLIC_BASE_URL: "https://relay.example",
  };
}

describe("maid poller", () => {
  it("sets a cursor on first sight and does not backfill history", async () => {
    const store = new MemoryMaidStore();
    const discord = new FakeDiscord();
    discord.messages.set("c1", [
      {
        id: "100",
        channel_id: "c1",
        content: "old",
        author: { id: "u1", username: "human" },
      },
    ]);
    const wakes: MaidWakePayload[] = [];

    await runMaidPollTick({
      env: env(),
      store,
      discord,
      now: () => Date.parse("2026-12-29T00:00:00Z"),
      wake: async (_url, _secret, payload) => {
        wakes.push(payload);
        return { ok: true, status: 200, error: null };
      },
    });

    expect((await store.getChannel("c1"))?.last_message_id).toBe("100");
    expect(store.messages.size).toBe(0);
    expect(wakes).toEqual([]);
  });

  it("wakes immediately on mention, sends typing, and dedupes the same message", async () => {
    const store = new MemoryMaidStore();
    const discord = new FakeDiscord();
    const wakes: MaidWakePayload[] = [];
    const wakeAuth: Array<{ url?: string; secret?: string }> = [];
    const deps = {
      env: env(),
      store,
      discord,
      now: () => Date.parse("2026-12-29T00:00:00Z"),
      wake: async (
        url: string | undefined,
        secret: string | undefined,
        payload: MaidWakePayload,
      ) => {
        wakeAuth.push({ url, secret });
        wakes.push(payload);
        return { ok: true, status: 200, error: null };
      },
    };

    await runMaidPollTick(deps);

    discord.channels[0] = {
      ...discord.channels[0]!,
      last_message_id: "101",
    };
    discord.messages.set("c1", [
      {
        id: "101",
        channel_id: "c1",
        content: `hello <@${MAID}>`,
        timestamp: "2026-12-29T00:00:10.000Z",
        author: { id: "owner-1", username: "owner", global_name: "Owner" },
        mentions: [{ id: MAID }],
      },
    ]);

    await runMaidPollTick(deps);
    await store.closeTurn(
      [...store.turns.values()][0]!.id,
      "skipped",
      "2026-12-29T00:00:11.000Z",
    );
    await runMaidPollTick(deps);

    expect(wakes).toHaveLength(1);
    expect(wakeAuth).toEqual([
      { url: "https://brain.example/wake", secret: "wake-secret" },
    ]);
    expect(wakes[0]?.event).toBe("direct");
    expect(wakes[0]?.messages[0]?.is_owner).toBe(true);
    expect(wakes[0]?.reply_endpoint).toBe("https://relay.example/maid/reply");
    expect(discord.typing).toEqual(["c1"]);
    expect(store.turns.size).toBe(1);
  });

  it("ignores bot messages and batches ambient guild chatter", async () => {
    const store = new MemoryMaidStore();
    const discord = new FakeDiscord();
    const wakes: MaidWakePayload[] = [];
    let now = Date.parse("2026-12-29T00:00:00Z");
    const deps = {
      env: env(),
      store,
      discord,
      now: () => now,
      wake: async (
        _url: string | undefined,
        _secret: string | undefined,
        payload: MaidWakePayload,
      ) => {
        wakes.push(payload);
        return { ok: true, status: 200, error: null };
      },
    };

    await runMaidPollTick(deps);
    discord.channels[0] = { ...discord.channels[0]!, last_message_id: "103" };
    discord.messages.set("c1", [
      {
        id: "101",
        channel_id: "c1",
        content: "bot says hi",
        author: { id: "relay", username: "relay", bot: true },
      },
      {
        id: "102",
        channel_id: "c1",
        content: "hello everyone",
        author: { id: "u2", username: "guest" },
      },
      {
        id: "103",
        channel_id: "c1",
        content: "anyone here?",
        author: { id: "u3", username: "guest2" },
      },
    ]);

    await runMaidPollTick(deps);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.event).toBe("ambient");
    expect(wakes[0]?.trigger_message_id).toBe("103");
    expect(wakes[0]?.messages.some((message) => message.is_bot)).toBe(true);

    await store.closeTurn(
      [...store.turns.values()][0]!.id,
      "skipped",
      new Date(now).toISOString(),
    );
    discord.channels[0] = { ...discord.channels[0]!, last_message_id: "104" };
    discord.messages.get("c1")!.push({
      id: "104",
      channel_id: "c1",
      content: "still chatting",
      author: { id: "u2", username: "guest" },
    });
    now += 10_000;
    await runMaidPollTick(deps);
    expect(wakes).toHaveLength(1);
  });
});
