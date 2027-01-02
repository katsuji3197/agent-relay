import { describe, expect, it } from "vitest";
import {
  classifyWakeEvent,
  isReplyToMaid,
  maidMentioned,
} from "../src/maid/policy";
import type { MaidDiscordMessage } from "../src/maid/types";

const MAID = "687197848978063377";

function message(
  partial: Partial<MaidDiscordMessage> & { id?: string },
): MaidDiscordMessage {
  return {
    id: partial.id ?? "1",
    channel_id: "c1",
    content: partial.content ?? "",
    author: partial.author ?? { id: "u1", username: "human" },
    mentions: partial.mentions,
    referenced_message: partial.referenced_message,
    message_reference: partial.message_reference,
  };
}

describe("maid trigger detection", () => {
  it("treats a mention of the maid as a direct trigger", () => {
    const mentioned = message({
      content: `hello <@${MAID}>`,
      mentions: [{ id: MAID, username: "ツンデレメイド" }],
    });
    expect(maidMentioned(mentioned, MAID)).toBe(true);
    expect(
      classifyWakeEvent({
        isDm: false,
        isBot: false,
        mentioned: true,
        replyToMaid: false,
      }),
    ).toBe("direct");
  });

  it("treats a reply to a maid message as a direct trigger", () => {
    const reply = message({
      content: "続き",
      referenced_message: {
        id: "m1",
        author: { id: MAID, username: "maid", bot: true },
      },
    });
    expect(isReplyToMaid(reply, MAID)).toBe(true);
    expect(
      classifyWakeEvent({
        isDm: false,
        isBot: false,
        mentioned: false,
        replyToMaid: true,
      }),
    ).toBe("direct");
  });

  it("treats any human DM as a direct trigger", () => {
    expect(
      classifyWakeEvent({
        isDm: true,
        isBot: false,
        mentioned: false,
        replyToMaid: false,
      }),
    ).toBe("direct");
  });

  it("classifies ordinary guild chatter as ambient", () => {
    expect(
      classifyWakeEvent({
        isDm: false,
        isBot: false,
        mentioned: false,
        replyToMaid: false,
      }),
    ).toBe("ambient");
  });

  it("ignores bot authors including the maid and the relay bot", () => {
    expect(
      classifyWakeEvent({
        isDm: true,
        isBot: true,
        mentioned: true,
        replyToMaid: true,
      }),
    ).toBeNull();
    expect(
      maidMentioned(
        message({
          content: "relay",
          author: { id: "relay-bot", bot: true },
        }),
        MAID,
      ),
    ).toBe(false);
  });
});
