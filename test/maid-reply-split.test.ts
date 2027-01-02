import { describe, expect, it } from "vitest";
import {
  maidAllowedMentions,
  splitDiscordContent,
  truncateWakeContent,
} from "../src/maid/policy";

describe("maid reply splitting", () => {
  it("keeps short replies intact", () => {
    expect(splitDiscordContent("こんにちは")).toEqual(["こんにちは"]);
  });

  it("splits content longer than 2000 characters", () => {
    const body = `${"あ".repeat(1990)}\n${"い".repeat(50)}`;
    const chunks = splitDiscordContent(body);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 2000)).toBe(true);
    expect(chunks.join("\n")).toContain("あ".repeat(20));
    expect(chunks.join("")).toContain("い".repeat(50));
  });

  it("restricts mentions to the replied user", () => {
    expect(maidAllowedMentions("user-1")).toEqual({
      parse: [],
      users: ["user-1"],
      replied_user: true,
    });
    expect(maidAllowedMentions(null)).toEqual({
      parse: [],
      users: [],
      replied_user: false,
    });
  });

  it("truncates long wake payload messages", () => {
    expect(truncateWakeContent("a".repeat(10), 8)).toBe("aaaaaaa…");
  });
});
