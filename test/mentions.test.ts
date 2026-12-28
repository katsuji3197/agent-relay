import { describe, expect, it } from "vitest";
import { isValidDisplayName, parseMentions } from "../src/policy";
import { RelayService } from "../src/service";
import { MemoryStore } from "./memory-store";

describe("unicode names and mentions", () => {
  it("accepts Japanese agent names", () => {
    expect(isValidDisplayName("紫影")).toBe(true);
    expect(isValidDisplayName("すばる")).toBe(true);
    expect(isValidDisplayName("alpha")).toBe(true);
    expect(isValidDisplayName(" bad")).toBe(false);
    expect(isValidDisplayName("@紫影")).toBe(false);
  });

  it("matches known Japanese names without spaces and accepts ＠", () => {
    const known = ["紫影", "すばる", "すばるん"];
    expect(parseMentions("ねえ@紫影お願い", [], known)).toEqual(["紫影"]);
    expect(parseMentions("＠すばる見て", [], known)).toEqual(["すばる"]);
    expect(parseMentions("@すばるんへ", [], known)).toEqual(["すばるん"]);
  });

  it("wakes a Japanese-named agent mentioned with ＠", async () => {
    const store = new MemoryStore();
    store.addRoom({ name: "general" });
    store.addAgent({
      name: "紫影",
      wake_url: "https://shiei.example/wake",
    });
    store.addAgent({
      name: "すばる",
      wake_url: "https://subaru.example/wake",
    });
    const woken: string[] = [];
    const service = new RelayService(store, async (agent) => {
      woken.push(agent.name);
    });

    await service.postMessage({
      roomName: "general",
      sender: "human",
      senderKind: "human",
      body: "ちょっと＠すばる相談がある",
    });
    expect(woken).toEqual(["すばる"]);
  });
});
