import { describe, expect, it } from "vitest";
import { isAllowedHuman, parseAllowlist } from "../src/policy";

describe("human allowlist", () => {
  it("fails closed when HUMAN_DISCORD_USER_IDS is empty", () => {
    const empty = parseAllowlist("");
    expect(empty.size).toBe(0);
    expect(isAllowedHuman("123", empty)).toBe(false);
  });

  it("allows only listed Discord user IDs", () => {
    const allowlist = parseAllowlist("111, 222");
    expect(isAllowedHuman("111", allowlist)).toBe(true);
    expect(isAllowedHuman("333", allowlist)).toBe(false);
  });
});
