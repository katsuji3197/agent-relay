import { describe, expect, it } from "vitest";
import type { MaidDiscordApi } from "../src/maid/discord";
import { handleMaidHttp } from "../src/maid/http";
import { ingestGatewayEvent } from "../src/maid/ingest";
import {
  gatewayHeartbeatFresh,
  maidPollIntervalMs,
} from "../src/maid/policy";
import { runMaidPollTick } from "../src/maid/poll";
import type { MaidWakePayload } from "../src/maid/types";
import type { Env } from "../src/types";
import { MemoryMaidStore } from "./maid-memory-store";

const MAID = "687197848978063377";

function env(): Env {
  return {
    DB: {} as D1Database,
    DISCORD_BOT_TOKEN: "relay",
    DISCORD_PUBLIC_KEY: "00",
    DISCORD_APPLICATION_ID: "app",
    HUMAN_DISCORD_USER_IDS: "owner-1",
    DISCORD_MAID_BOT_TOKEN: "maid-token",
    DISCORD_MAID_BOT_USER_ID: MAID,
    MAID_API_KEY: "maid-secret",
    MAID_GATEWAY_SECRET: "gateway-secret",
    MAID_WAKE_URL: "https://brain.example/wake",
    MAID_PUBLIC_BASE_URL: "https://relay.example",
  };
}

class FakeDiscord implements MaidDiscordApi {
  typing: string[] = [];
  messages = new Map<string, Array<{
    id: string;
    channel_id: string;
    content: string;
    author: { id: string; username: string; bot?: boolean };
    mentions?: Array<{ id: string }>;
  }>>();
  channels = [
    {
      id: "c1",
      type: 0,
      name: "general",
      guild_id: "g1",
      last_message_id: "100",
    },
  ];

  blockedUntilMs(): number {
    return 0;
  }
  async getSelf() {
    return { id: MAID, username: "maid", bot: true };
  }
  async listGuilds() {
    return [{ id: "g1", name: "home" }];
  }
  async listGuildChannels() {
    return this.channels;
  }
  async listActiveThreads() {
    return [];
  }
  async openDm(): Promise<{ id: string; type: number; last_message_id: string }> {
    throw new Error("poller should not open unregistered DMs");
  }
  async getChannel(channelId: string) {
    return { id: channelId, type: 1, last_message_id: "1" };
  }
  async listMessagesAfter(channelId: string, afterId: string) {
    return (this.messages.get(channelId) ?? []).filter(
      (message) => BigInt(message.id) > BigInt(afterId),
    );
  }
  async listRecentMessages() {
    return [];
  }
  async sendTyping(channelId: string) {
    this.typing.push(channelId);
  }
  async postMessage() {
    return { id: "posted" };
  }
}

function gatewayRequest(
  path: string,
  body: unknown,
  secret = "gateway-secret",
): Request {
  return new Request(`https://relay.example${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

const mentionEvent = {
  id: "101",
  channel_id: "c1",
  guild_id: "g1",
  guild_name: "home",
  channel_name: "general",
  is_dm: false,
  is_thread: false,
  content: `hello <@${MAID}>`,
  timestamp: "2026-12-29T00:00:10.000Z",
  author: { id: "owner-1", username: "owner", global_name: "Owner" },
  mentions: [{ id: MAID }],
  reply_to: null,
  reply_author_id: null,
};

describe("maid gateway endpoints", () => {
  it("rejects gateway calls without the gateway secret", async () => {
    const store = new MemoryMaidStore();
    const missing = await handleMaidHttp(
      new Request("https://relay.example/maid/gateway/heartbeat", {
        method: "POST",
      }),
      env(),
      store,
      null,
    );
    expect(missing?.status).toBe(401);

    const wrong = await handleMaidHttp(
      gatewayRequest("/maid/gateway/event", mentionEvent, "maid-secret"),
      env(),
      store,
      null,
    );
    expect(wrong?.status).toBe(401);
  });

  it("records heartbeat freshness and exposes status", async () => {
    const store = new MemoryMaidStore();
    let now = Date.parse("2026-12-29T00:00:00Z");
    const heartbeat = await handleMaidHttp(
      gatewayRequest("/maid/gateway/heartbeat", { at: now }),
      env(),
      store,
      null,
      () => now,
    );
    expect(heartbeat?.status).toBe(200);

    const status = await handleMaidHttp(
      new Request("https://relay.example/maid/gateway/status", {
        headers: { authorization: "Bearer maid-secret" },
      }),
      env(),
      store,
      null,
      () => now + 10_000,
    );
    expect(status?.status).toBe(200);
    expect(await status?.json()).toMatchObject({
      gateway_fresh: true,
      poll_interval_ms: 60_000,
    });

    now += 91_000;
    expect(
      gatewayHeartbeatFresh(store.config.get("gateway_heartbeat_at_ms"), now),
    ).toBe(false);
    expect(maidPollIntervalMs(false)).toBe(10_000);
    expect(maidPollIntervalMs(true)).toBe(60_000);
  });

  it("wakes immediately for a gateway mention and ignores bots", async () => {
    const store = new MemoryMaidStore();
    await store.upsertChannel({
      id: "c1",
      guild_id: "g1",
      name: "general",
      is_dm: false,
      is_thread: false,
      last_message_id: "100",
      mode: "on",
      cooldown_ms: null,
      last_wake_at: null,
      consecutive_maid_replies: 0,
      last_human_at: null,
    });
    const discord = new FakeDiscord();
    const wakes: MaidWakePayload[] = [];

    const bot = await handleMaidHttp(
      gatewayRequest("/maid/gateway/event", {
        ...mentionEvent,
        id: "100b",
        author: { id: "bot-1", username: "bot", bot: true },
      }),
      env(),
      store,
      discord,
    );
    expect(await bot?.json()).toMatchObject({ ignored: true });

    const response = await handleMaidHttp(
      gatewayRequest("/maid/gateway/event", mentionEvent),
      env(),
      store,
      discord,
      () => Date.parse("2026-12-29T00:00:10Z"),
      async (_url, _secret, payload) => {
        wakes.push(payload);
        return { ok: true, status: 200, error: null };
      },
    );
    expect(response?.status).toBe(200);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.event).toBe("direct");
    expect(discord.typing).toEqual(["c1"]);
    expect((await store.getChannel("c1"))?.last_message_id).toBe("101");
  });

  it("accepts a DM from any user via gateway", async () => {
    const store = new MemoryMaidStore();
    const wakes: MaidWakePayload[] = [];
    const result = await ingestGatewayEvent(
      {
        env: env(),
        store,
        discord: new FakeDiscord(),
        now: () => Date.parse("2026-12-29T00:00:00Z"),
        wake: async (_url, _secret, payload) => {
          wakes.push(payload);
          return { ok: true, status: 200, error: null };
        },
      },
      {
        id: "501",
        channel_id: "dm-1",
        guild_id: null,
        guild_name: null,
        channel_name: "DM",
        is_dm: true,
        is_thread: false,
        content: "ひみつ",
        timestamp: "2026-12-29T00:00:00.000Z",
        author: { id: "stranger", username: "guest" },
        mentions: [],
        reply_to: null,
        reply_author_id: null,
      },
    );
    expect(result.accepted).toBe(true);
    expect(wakes[0]?.event).toBe("direct");
    expect(await store.listDmUsers()).toEqual([
      { user_id: "stranger", channel_id: "dm-1" },
    ]);
  });

  it("does not wake twice when the poller later sees the same message", async () => {
    const store = new MemoryMaidStore();
    const discord = new FakeDiscord();
    const wakes: MaidWakePayload[] = [];
    const wake = async (
      _url: string | undefined,
      _secret: string | undefined,
      payload: MaidWakePayload,
    ) => {
      wakes.push(payload);
      return { ok: true, status: 200, error: null };
    };

    await runMaidPollTick({
      env: env(),
      store,
      discord,
      now: () => Date.parse("2026-12-29T00:00:00Z"),
      wake,
    });

    await ingestGatewayEvent(
      {
        env: env(),
        store,
        discord,
        now: () => Date.parse("2026-12-29T00:00:10Z"),
        wake,
      },
      mentionEvent,
    );
    expect(wakes).toHaveLength(1);

    discord.channels[0] = { ...discord.channels[0]!, last_message_id: "101" };
    discord.messages.set("c1", [
      {
        id: "101",
        channel_id: "c1",
        content: mentionEvent.content,
        author: { id: "owner-1", username: "owner" },
        mentions: [{ id: MAID }],
      },
    ]);
    await store.closeTurn(
      [...store.turns.values()][0]!.id,
      "skipped",
      "2026-12-29T00:00:11.000Z",
    );
    await runMaidPollTick({
      env: env(),
      store,
      discord,
      now: () => Date.parse("2026-12-29T00:00:20Z"),
      wake,
    });
    expect(wakes).toHaveLength(1);
    expect(store.turns.size).toBe(1);
  });
});
