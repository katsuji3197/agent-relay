import { describe, expect, it } from "vitest";
import { MemoryMaidStore } from "./maid-memory-store";

describe("maid wake dedupe", () => {
  it("never inserts two turns for the same trigger message", async () => {
    const store = new MemoryMaidStore();
    const turn = {
      id: "t1",
      channel_id: "c1",
      guild_id: "g1",
      trigger_message_id: "m1",
      event: "direct" as const,
      status: "pending" as const,
      wake_ok: null,
      wake_status: null,
      wake_error: null,
      created_at: "2026-12-29T00:00:00.000Z",
      expires_at: "2026-12-29T00:15:00.000Z",
      closed_at: null,
    };

    expect(await store.insertTurn(turn)).toBe(true);
    expect(
      await store.insertTurn({ ...turn, id: "t2", event: "ambient" }),
    ).toBe(false);
    expect(await store.getTurnByTrigger("m1")).toMatchObject({ id: "t1" });
    expect(store.turns.size).toBe(1);
  });

  it("never logs the same Discord message twice", async () => {
    const store = new MemoryMaidStore();
    const message = {
      id: "m1",
      channel_id: "c1",
      guild_id: "g1",
      author_id: "u1",
      author_name: "human",
      is_bot: false,
      is_owner: false,
      content: "hi",
      reply_to: null,
      created_at: "2026-12-29T00:00:00.000Z",
    };
    expect(await store.insertMessage(message)).toBe(true);
    expect(await store.insertMessage({ ...message, content: "again" })).toBe(
      false,
    );
    expect(store.messages.size).toBe(1);
  });
});
