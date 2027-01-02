import { afterEach, describe, expect, it } from "vitest";
import { MaidDiscordClient } from "../src/maid/discord";
import { postMaidWake } from "../src/maid/wake";
import type { MaidWakePayload } from "../src/maid/types";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function installStrictGlobalFetch(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): void {
  globalThis.fetch = function strictFetch(
    this: unknown,
    input: RequestInfo | URL,
    init?: RequestInit,
  ) {
    if (this != null && this !== globalThis) {
      throw new TypeError(
        "Illegal invocation: function called with incorrect `this` reference",
      );
    }
    return handler(input, init);
  } as typeof fetch;
}

describe("maid fetch binding", () => {
  it("calls the default global fetch without a client this reference", async () => {
    installStrictGlobalFetch(async () => {
      return new Response(JSON.stringify({ id: "bot", username: "maid" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const client = new MaidDiscordClient("token");
    await expect(client.getSelf()).resolves.toMatchObject({ id: "bot" });
  });

  it("posts wake JSON with Authorization Bearer MAID_WAKE_SECRET", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    installStrictGlobalFetch(async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response("{}", { status: 200 });
    });

    const payload: MaidWakePayload = {
      event: "direct",
      turn_id: "turn-1",
      guild: { id: "g1", name: "home" },
      channel: { id: "c1", name: "general", is_dm: false, is_thread: false },
      trigger_message_id: "m1",
      messages: [],
      reply_endpoint: "https://relay.example/maid/reply",
    };

    const result = await postMaidWake(
      "https://brain.example/wake",
      "wake-secret",
      payload,
    );

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://brain.example/wake");
    expect(calls[0]?.init?.method).toBe("POST");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer wake-secret");
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      event: "direct",
      turn_id: "turn-1",
      reply_endpoint: "https://relay.example/maid/reply",
    });
  });
});
