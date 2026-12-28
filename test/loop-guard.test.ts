import { describe, expect, it } from "vitest";
import { RelayService } from "../src/service";
import { MemoryStore } from "./memory-store";

describe("loop guard", () => {
  it("caps consecutive agent messages and resets after a human message", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "general", loop_guard_limit: 5 });
    store.addAgent({ name: "alpha" });
    const service = new RelayService(store);

    for (let i = 0; i < 5; i++) {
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
