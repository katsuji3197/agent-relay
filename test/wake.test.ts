import { describe, expect, it } from "vitest";
import { isHttpsUrl, selectWakeTargets } from "../src/policy";
import { RelayService } from "../src/service";
import type { Agent } from "../src/types";
import { MemoryStore } from "./memory-store";

describe("mention-only wake", () => {
  it("wakes mentioned agents with https URLs and never the sender", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "general" });
    store.addAgent({
      name: "alpha",
      wake_url: "https://alpha.example/wake",
    });
    store.addAgent({
      name: "beta",
      wake_url: "https://beta.example/wake",
    });
    store.addAgent({
      name: "gamma",
      wake_url: "https://gamma.example/wake",
    });

    const woken: string[] = [];
    const service = new RelayService(store, async (agent) => {
      woken.push(agent.name);
    });

    const result = await service.postMessage({
      roomName: "general",
      sender: "alpha",
      senderKind: "agent",
      body: "hey @beta and @alpha, ignore @nobody",
    });

    expect(result.ok).toBe(true);
    expect(woken).toEqual(["beta"]);
  });

  it("does not wake agents that were not mentioned", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "general" });
    store.addAgent({
      name: "beta",
      wake_url: "https://beta.example/wake",
    });
    const woken: string[] = [];
    const service = new RelayService(store, async (agent) => {
      woken.push(agent.name);
    });

    await service.postMessage({
      roomName: "general",
      sender: "human",
      senderKind: "human",
      body: "no mentions here",
    });
    expect(woken).toEqual([]);
  });

  it("rejects non-https wake URLs", () => {
    expect(isHttpsUrl("https://ok.example/wake")).toBe(true);
    expect(isHttpsUrl("http://insecure.example/wake")).toBe(false);

    const agents: Agent[] = [
      {
        id: "1",
        name: "beta",
        token_hash: "x",
        wake_url: "http://beta.example/wake",
        wake_secret: null,
      },
    ];
    expect(selectWakeTargets(agents, ["beta"], "human")).toEqual([]);
  });
});
