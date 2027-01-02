import { describe, expect, it } from "vitest";
import {
  decideChannelWake,
  DEFAULT_MAID_CONFIG,
} from "../src/maid/policy";
import type { MaidChannel, MaidObservedMessage } from "../src/maid/types";

function channel(partial: Partial<MaidChannel> = {}): MaidChannel {
  return {
    id: "c1",
    guild_id: "g1",
    name: "general",
    is_dm: false,
    is_thread: false,
    last_message_id: "10",
    mode: "on",
    cooldown_ms: null,
    last_wake_at: null,
    consecutive_maid_replies: 0,
    last_human_at: null,
    ...partial,
  };
}

function observed(
  partial: Partial<MaidObservedMessage> & { id: string },
): MaidObservedMessage {
  return {
    channel_id: "c1",
    guild_id: "g1",
    author_id: "u1",
    author_name: "human",
    is_bot: false,
    is_owner: false,
    content: "hello",
    reply_to: null,
    created_at: "2026-12-29T00:00:00.000Z",
    mentioned_maid: false,
    reply_to_maid: false,
    ...partial,
  };
}

describe("maid ambient batching and guards", () => {
  it("wakes once for ambient chatter after the cooldown", () => {
    const decision = decideChannelWake({
      channel: channel({ last_wake_at: "2026-12-29T00:00:00.000Z" }),
      newMessages: [
        observed({ id: "11", content: "one" }),
        observed({ id: "12", content: "two" }),
      ],
      pendingTurn: false,
      hourlyWakes: 0,
      config: DEFAULT_MAID_CONFIG,
      nowMs: Date.parse("2026-12-29T00:03:00.000Z"),
    });
    expect(decision).toMatchObject({
      wake: true,
      event: "ambient",
      trigger: { id: "12" },
    });
  });

  it("does not wake ambient messages during the cooldown window", () => {
    const decision = decideChannelWake({
      channel: channel({ last_wake_at: "2026-12-29T00:00:00.000Z" }),
      newMessages: [observed({ id: "11" })],
      pendingTurn: false,
      hourlyWakes: 0,
      config: DEFAULT_MAID_CONFIG,
      nowMs: Date.parse("2026-12-29T00:02:59.000Z"),
    });
    expect(decision).toEqual({ wake: false, reason: "cooldown" });
  });

  it("wakes immediately for a mention even during cooldown", () => {
    const decision = decideChannelWake({
      channel: channel({ last_wake_at: "2026-12-29T00:02:00.000Z" }),
      newMessages: [
        observed({ id: "11", content: "ambient" }),
        observed({ id: "12", content: "hey", mentioned_maid: true }),
      ],
      pendingTurn: false,
      hourlyWakes: 0,
      config: DEFAULT_MAID_CONFIG,
      nowMs: Date.parse("2026-12-29T00:02:10.000Z"),
    });
    expect(decision).toMatchObject({
      wake: true,
      event: "direct",
      trigger: { id: "12" },
    });
  });

  it("respects the hourly wake cap and consecutive reply limit", () => {
    expect(
      decideChannelWake({
        channel: channel(),
        newMessages: [observed({ id: "11" })],
        pendingTurn: false,
        hourlyWakes: 30,
        config: DEFAULT_MAID_CONFIG,
        nowMs: Date.now(),
      }),
    ).toEqual({ wake: false, reason: "hourly_cap" });

    expect(
      decideChannelWake({
        channel: channel({ consecutive_maid_replies: 3 }),
        newMessages: [observed({ id: "11", mentioned_maid: true })],
        pendingTurn: false,
        hourlyWakes: 0,
        config: DEFAULT_MAID_CONFIG,
        nowMs: Date.now(),
      }),
    ).toEqual({ wake: false, reason: "consecutive_limit" });
  });

  it("does not wake a channel that is turned off", () => {
    expect(
      decideChannelWake({
        channel: channel({ mode: "off" }),
        newMessages: [observed({ id: "11", mentioned_maid: true })],
        pendingTurn: false,
        hourlyWakes: 0,
        config: DEFAULT_MAID_CONFIG,
        nowMs: Date.now(),
      }),
    ).toEqual({ wake: false, reason: "channel_off" });
  });
});
