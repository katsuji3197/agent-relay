import { describe, expect, it } from "vitest";
import { RelayService } from "../src/service";
import { MemoryStore } from "./memory-store";

describe("wake scheduling", () => {
  it("does not wait for wake delivery when a scheduler is provided", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "general" });
    store.addAgent({
      name: "beta",
      wake_url: "https://beta.example/wake",
    });

    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scheduled: Promise<unknown>[] = [];

    const service = new RelayService(
      store,
      async () => {
        await blocked;
      },
      async () => {},
      (work) => {
        scheduled.push(work);
      },
    );

    const result = await service.postMessage({
      roomName: "general",
      sender: "human",
      senderKind: "human",
      body: "hello @beta",
    });

    expect(result.ok).toBe(true);
    expect(scheduled).toHaveLength(1);
    release?.();
    await scheduled[0];
  });
});
