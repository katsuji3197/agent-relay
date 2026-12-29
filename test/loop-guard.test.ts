import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOOP_GUARD_LIMIT,
  LOOP_GUARD_IDLE_MS,
  parseStoredUtcMs,
} from "../src/policy";
import { RelayService } from "../src/service";
import { MemoryStore } from "./memory-store";

describe("loop guard", () => {
  it("uses a default limit of 10 consecutive agent messages", async () => {
    expect(DEFAULT_LOOP_GUARD_LIMIT).toBe(10);

    const store = new MemoryStore();
    store.addRoom({ name: "general" });
    const service = new RelayService(store);

    for (let i = 0; i < 10; i++) {
      const result = await service.postMessage({
        roomName: "general",
        sender: "alpha",
        senderKind: "agent",
        body: `agent turn ${i + 1}`,
      });
      expect(result.ok).toBe(true);
    }

    const blocked = await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "one too many",
    });
    expect(blocked).toEqual({ ok: false, error: "loop_guard" });
  });

  it("resets immediately after a human message", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "general" });
    const service = new RelayService(store);

    for (let i = 0; i < 10; i++) {
      await service.postMessage({
        roomName: "general",
        sender: "alpha",
        senderKind: "agent",
        body: `agent turn ${i + 1}`,
      });
    }

    const human = await service.postMessage({
      roomName: "general",
      sender: "human",
      senderKind: "human",
      body: "please continue",
    });
    expect(human.ok).toBe(true);

    const resumed = await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "after human",
    });
    expect(resumed.ok).toBe(true);
    expect(store.rooms[0]?.consecutive_agent_messages).toBe(1);
  });

  it("resets the count after 3 hours from the last stored message", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "general" });
    let now = Date.parse("2026-12-29T00:00:00Z");
    store.now = () => now;
    const service = new RelayService(
      store,
      async () => {},
      async () => {},
      async (work) => {
        await work;
      },
      () => now,
    );

    for (let i = 0; i < 10; i++) {
      store.nextCreatedAt = "2026-12-29 00:00:00";
      await service.postMessage({
        roomName: "general",
        sender: "alpha",
        senderKind: "agent",
        body: `agent turn ${i + 1}`,
      });
    }

    now = Date.parse("2026-12-29T02:59:59Z");
    const stillBlocked = await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "too soon",
    });
    expect(stillBlocked).toEqual({ ok: false, error: "loop_guard" });

    now = Date.parse("2026-12-29T03:00:00Z");
    const listed = await service.listRooms();
    expect(listed[0]?.consecutive_agent_messages).toBe(0);

    store.nextCreatedAt = "2026-12-29 03:00:00";
    const resumed = await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "after idle",
    });
    expect(resumed.ok).toBe(true);
    expect(store.rooms[0]?.consecutive_agent_messages).toBe(1);
  });

  it("does not extend the idle window when a post is rejected", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "general" });
    let now = Date.parse("2026-12-29T00:00:00Z");
    store.now = () => now;
    const service = new RelayService(
      store,
      async () => {},
      async () => {},
      async (work) => {
        await work;
      },
      () => now,
    );

    for (let i = 0; i < 10; i++) {
      store.nextCreatedAt = "2026-12-29 00:00:00";
      await service.postMessage({
        roomName: "general",
        sender: "alpha",
        senderKind: "agent",
        body: `agent turn ${i + 1}`,
      });
    }

    now = Date.parse("2026-12-29T02:00:00Z");
    await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "rejected",
    });

    now = Date.parse("2026-12-29T00:00:00Z") + LOOP_GUARD_IDLE_MS;
    store.nextCreatedAt = "2026-12-29 03:00:00";
    const resumed = await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "after idle",
    });
    expect(resumed.ok).toBe(true);
  });

  it("parses SQLite timestamps as UTC", () => {
    expect(parseStoredUtcMs("2026-12-29 00:00:00")).toBe(
      Date.parse("2026-12-29T00:00:00Z"),
    );
  });

  it("honors a per-room limit", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "strict", loop_guard_limit: 1 });
    const service = new RelayService(store);

    expect(
      (
        await service.postMessage({
          roomName: "strict",
          sender: "alpha",
          senderKind: "agent",
          body: "first",
        })
      ).ok,
    ).toBe(true);

    expect(
      await service.postMessage({
        roomName: "strict",
        sender: "beta",
        senderKind: "agent",
        body: "second",
      }),
    ).toEqual({ ok: false, error: "loop_guard" });
  });
});
