import { describe, expect, it } from "vitest";
import { RelayService } from "../src/service";
import { MemoryStore } from "./memory-store";

describe("idempotency", () => {
  it("returns the original message and does not increment the loop guard twice", async () => {
    const store = new MemoryStore();
    const room = store.addRoom({ name: "general", loop_guard_limit: 5 });
    const service = new RelayService(store);

    const first = await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "hello",
      idempotencyKey: "retry-1",
    });
    const second = await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "hello again",
      idempotencyKey: "retry-1",
    });

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.duplicate).toBe(true);
    expect(second.message.seq).toBe(first.message.seq);
    expect(store.messages).toHaveLength(1);
    expect(room.consecutive_agent_messages).toBe(1);
  });
});
