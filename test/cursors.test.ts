import { describe, expect, it } from "vitest";
import { RelayService } from "../src/service";
import { MemoryStore } from "./memory-store";

describe("per-room cursors", () => {
  it("does not skip unread messages in another room", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "alpha-room" });
    store.addRoom({ name: "beta-room" });
    const reader = store.addAgent({ name: "reader" });
    const service = new RelayService(store);

    await service.postMessage({
      roomName: "beta-room",
      sender: "human",
      senderKind: "human",
      body: "beta first",
    });
    await service.postMessage({
      roomName: "alpha-room",
      sender: "human",
      senderKind: "human",
      body: "alpha later",
    });

    const alpha = await service.getMessages(reader, undefined, "alpha-room");
    expect(alpha.messages.map((message) => message.framed)).toEqual([
      "[human] alpha later",
    ]);
    expect(alpha.messages[0]?.room).toBe("alpha-room");

    const beta = await service.getMessages(reader, undefined, "beta-room");
    expect(beta.messages.map((message) => message.framed)).toEqual([
      "[human] beta first",
    ]);
    expect(beta.messages[0]?.room).toBe("beta-room");
  });
});
