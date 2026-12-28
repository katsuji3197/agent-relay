import { describe, expect, it } from "vitest";
import {
  DISCORD_EMPTY_CHANNEL_CURSOR,
  startingDiscordCursor,
} from "../src/policy";

describe("discord poll cursor", () => {
  it("persists a starting point when the channel is empty", () => {
    expect(startingDiscordCursor(undefined)).toBe(DISCORD_EMPTY_CHANNEL_CURSOR);
  });

  it("uses the newest existing message when the channel is not empty", () => {
    expect(startingDiscordCursor("1234567890")).toBe("1234567890");
  });
});
