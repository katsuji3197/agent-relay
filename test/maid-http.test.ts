import { describe, expect, it } from "vitest";
import type { MaidDiscordApi } from "../src/maid/discord";
import { handleMaidHttp } from "../src/maid/http";
import type { Env } from "../src/types";
import { MemoryMaidStore } from "./maid-memory-store";

function env(): Env {
  return {
    DB: {} as D1Database,
    DISCORD_BOT_TOKEN: "relay",
    DISCORD_PUBLIC_KEY: "00",
    DISCORD_APPLICATION_ID: "app",
    HUMAN_DISCORD_USER_IDS: "owner-1",
    DISCORD_MAID_BOT_TOKEN: "maid-token",
    MAID_API_KEY: "maid-secret",
  };
}

class FakeDiscord implements Pick<MaidDiscordApi, "postMessage" | "listRecentMessages"> {
  posts: Array<{
    channelId: string;
    content: string;
    replyToMessageId?: string | null;
    repliedUserId?: string | null;
  }> = [];

  async listRecentMessages() {
    return [];
  }

  async postMessage(
    channelId: string,
    payload: {
      content: string;
      replyToMessageId?: string | null;
      repliedUserId?: string | null;
    },
  ) {
    this.posts.push({ channelId, ...payload });
    return { id: `m${this.posts.length}` };
  }
}

async function seedTurn(store: MemoryMaidStore) {
  await store.upsertChannel({
    id: "c1",
    guild_id: "g1",
    name: "general",
    is_dm: false,
    is_thread: false,
    last_message_id: "10",
    mode: "on",
    cooldown_ms: null,
    last_wake_at: null,
    consecutive_maid_replies: 0,
    last_human_at: null,
  });
  await store.insertMessage({
    id: "10",
    channel_id: "c1",
    guild_id: "g1",
    author_id: "u1",
    author_name: "human",
    is_bot: false,
    is_owner: false,
    content: "hi",
    reply_to: null,
    created_at: "2026-12-29T00:00:00.000Z",
  });
  await store.insertTurn({
    id: "turn-1",
    channel_id: "c1",
    guild_id: "g1",
    trigger_message_id: "10",
    event: "direct",
    status: "pending",
    wake_ok: true,
    wake_status: 200,
    wake_error: null,
    created_at: "2026-12-29T00:00:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z",
    closed_at: null,
  });
}

describe("maid reply api", () => {
  it("rejects missing auth", async () => {
    const response = await handleMaidHttp(
      new Request("https://relay.example/maid/reply", { method: "POST" }),
      env(),
      new MemoryMaidStore(),
      null,
    );
    expect(response?.status).toBe(401);
  });

  it("posts a split reply as the maid and closes the turn", async () => {
    const store = new MemoryMaidStore();
    await seedTurn(store);
    const discord = new FakeDiscord();
    const content = `${"a".repeat(1990)}\n${"b".repeat(20)}`;

    const response = await handleMaidHttp(
      new Request("https://relay.example/maid/reply", {
        method: "POST",
        headers: {
          authorization: "Bearer maid-secret",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          turn_id: "turn-1",
          content,
          reply_to_message_id: "10",
        }),
      }),
      env(),
      store,
      discord as unknown as MaidDiscordApi,
      () => Date.parse("2026-12-29T00:01:00Z"),
    );

    expect(response?.status).toBe(200);
    expect(discord.posts.length).toBeGreaterThan(1);
    expect(discord.posts[0]?.replyToMessageId).toBe("10");
    expect(discord.posts[0]?.repliedUserId).toBe("u1");
    expect(discord.posts[1]?.replyToMessageId).toBeNull();
    expect((await store.getTurn("turn-1"))?.status).toBe("replied");
    expect((await store.getChannel("c1"))?.consecutive_maid_replies).toBe(1);
  });

  it("allows a proactive post only while a turn is open", async () => {
    const store = new MemoryMaidStore();
    await seedTurn(store);
    const discord = new FakeDiscord();

    const denied = await handleMaidHttp(
      new Request("https://relay.example/maid/reply", {
        method: "POST",
        headers: {
          authorization: "Bearer maid-secret",
          "content-type": "application/json",
        },
        body: JSON.stringify({ channel_id: "other", content: "nope" }),
      }),
      env(),
      store,
      discord as unknown as MaidDiscordApi,
    );
    expect(denied?.status).toBe(409);

    const allowed = await handleMaidHttp(
      new Request("https://relay.example/maid/reply", {
        method: "POST",
        headers: {
          authorization: "Bearer maid-secret",
          "content-type": "application/json",
        },
        body: JSON.stringify({ channel_id: "c1", content: "joining in" }),
      }),
      env(),
      store,
      discord as unknown as MaidDiscordApi,
    );
    expect(allowed?.status).toBe(200);
    expect(discord.posts[0]?.content).toBe("joining in");
  });
});
