import { describe, expect, it } from "vitest";
import { MaidDiscordClient } from "../src/maid/discord";
import {
  bucketWaitMs,
  DiscordRateLimitError,
  DiscordRateLimiter,
  nextAlarmDelayMs,
  parseRetryAfterMs,
  readRateLimitSnapshot,
} from "../src/maid/rate-limit";

describe("maid discord rate limits", () => {
  it("reads retry_after from a 429 body and headers", () => {
    const headers = new Headers({
      "retry-after": "1.5",
      "x-ratelimit-reset-after": "2",
    });
    expect(parseRetryAfterMs(headers, { retry_after: 0.25 })).toBe(250);
    expect(parseRetryAfterMs(new Headers({ "retry-after": "1.5" }), {})).toBe(
      1500,
    );
  });

  it("waits when a bucket reports remaining 0", () => {
    const snapshot = readRateLimitSnapshot(
      200,
      new Headers({
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset-after": "0.4",
      }),
      null,
    );
    expect(bucketWaitMs(snapshot)).toBe(400);
  });

  it("backs off instead of sleeping through a long 429", async () => {
    let now = 1_000;
    const limiter = new DiscordRateLimiter(
      () => now,
      async () => {
        throw new Error("should not sleep");
      },
      2_000,
    );
    limiter.observe(
      "GET:/channels/:id/messages",
      429,
      new Headers({ "x-ratelimit-global": "true" }),
      { retry_after: 12, global: true },
    );
    await expect(
      limiter.beforeRequest("GET:/channels/:id/messages"),
    ).rejects.toBeInstanceOf(DiscordRateLimitError);
    expect(nextAlarmDelayMs(10_000, limiter.blockedUntilMs(), now)).toBe(12_000);
  });

  it("retries a short 429 using retry_after", async () => {
    const calls: string[] = [];
    let now = 0;
    const limiter = new DiscordRateLimiter(
      () => now,
      async (ms) => {
        now += ms;
      },
      2_000,
    );
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      if (calls.length === 1) {
        return new Response(JSON.stringify({ retry_after: 0.01 }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ id: "bot", username: "maid" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const client = new MaidDiscordClient("token", limiter, fetchImpl);
    await expect(client.getSelf()).resolves.toMatchObject({ id: "bot" });
    expect(calls).toHaveLength(2);
  });
});
