import { parseAllowlist } from "../policy";
import type { Env } from "../types";
import type { MaidDiscordApi } from "./discord";
import {
  buildWakePayload,
  compareSnowflakes,
  decideChannelWake,
  DEFAULT_MAID_BOT_USER_ID,
  isBotAuthor,
  isReplyToMaid,
  isoFromMs,
  maidDisplayName,
  maidMentioned,
  MAID_CONTEXT_MESSAGE_LIMIT,
  mergeMaidConfig,
  replyEndpointFromBase,
  replyTargetId,
  startingMaidCursor,
} from "./policy";
import type { MaidStore } from "./store";
import type {
  MaidChannel,
  MaidDiscordMessage,
  MaidObservedMessage,
} from "./types";
import { postMaidWake } from "./wake";

export type MaidIngestDeps = {
  env: Env;
  store: MaidStore;
  discord: MaidDiscordApi | null;
  now?: () => number;
  wake?: typeof postMaidWake;
};

export type MaidGatewayEvent = {
  id: string;
  channel_id: string;
  guild_id: string | null;
  guild_name: string | null;
  channel_name: string;
  is_dm: boolean;
  is_thread: boolean;
  content: string;
  timestamp: string;
  author: {
    id: string;
    username?: string;
    global_name?: string | null;
    bot?: boolean;
  };
  mentions: Array<{ id: string }>;
  reply_to: string | null;
  reply_author_id: string | null;
};

export function observeMessage(
  message: MaidDiscordMessage,
  channel: MaidChannel,
  maidUserId: string,
  owners: Set<string>,
  replyAuthorId: string | null,
): MaidObservedMessage | null {
  const author = message.author;
  if (!author?.id) return null;
  return {
    id: message.id,
    channel_id: channel.id,
    guild_id: channel.guild_id,
    author_id: author.id,
    author_name: maidDisplayName(author),
    is_bot: isBotAuthor(message),
    is_owner: owners.has(author.id),
    content: message.content ?? "",
    reply_to: replyTargetId(message),
    created_at: message.timestamp ?? isoFromMs(Date.now()),
    mentioned_maid: maidMentioned(message, maidUserId),
    reply_to_maid: isReplyToMaid(message, maidUserId, replyAuthorId),
  };
}

export async function maybeWakeChannel(
  deps: MaidIngestDeps,
  channel: MaidChannel,
  newMessages: MaidObservedMessage[],
  guildName: string | null,
  nowMs: number,
  configMap?: Record<string, string>,
): Promise<void> {
  const config = mergeMaidConfig(
    configMap ?? (await deps.store.getConfigMap()),
    deps.env,
  );
  const nowIso = isoFromMs(nowMs);
  const pending = await deps.store.getPendingTurnForChannel(channel.id, nowIso);
  const hourAgo = isoFromMs(nowMs - 60 * 60 * 1000);
  const hourlyWakes = await deps.store.countTurnsSince(hourAgo);
  const fresh = (await deps.store.getChannel(channel.id)) ?? channel;

  const decision = decideChannelWake({
    channel: fresh,
    newMessages,
    pendingTurn: Boolean(pending),
    hourlyWakes,
    config,
    nowMs,
  });
  if (!decision.wake) return;

  const existing = await deps.store.getTurnByTrigger(decision.trigger.id);
  if (existing) return;

  const turnId = crypto.randomUUID();
  const inserted = await deps.store.insertTurn({
    id: turnId,
    channel_id: channel.id,
    guild_id: channel.guild_id,
    trigger_message_id: decision.trigger.id,
    event: decision.event,
    status: "pending",
    wake_ok: null,
    wake_status: null,
    wake_error: null,
    created_at: nowIso,
    expires_at: isoFromMs(nowMs + config.turnTtlMs),
    closed_at: null,
  });
  if (!inserted) return;

  await deps.store.markChannelWake(channel.id, nowIso);

  if (decision.event === "direct" && deps.discord) {
    try {
      await deps.discord.sendTyping(channel.id);
    } catch (error) {
      console.error("maid typing failed", channel.id, error);
    }
  }

  const recent = await deps.store.listRecentMessages(
    channel.id,
    MAID_CONTEXT_MESSAGE_LIMIT,
  );
  const payload = buildWakePayload({
    event: decision.event,
    turnId,
    guild: channel.guild_id
      ? { id: channel.guild_id, name: guildName ?? "" }
      : null,
    channel: fresh,
    triggerMessageId: decision.trigger.id,
    messages: recent,
    replyEndpoint: replyEndpointFromBase(deps.env.MAID_PUBLIC_BASE_URL),
  });

  const wake = deps.wake ?? postMaidWake;
  const result = await wake(
    deps.env.MAID_WAKE_URL,
    deps.env.MAID_WAKE_SECRET,
    payload,
  );
  await deps.store.updateTurnWake(turnId, result);
  if (!result.ok) {
    console.error("maid wake failed", turnId, result.error);
  }
}

async function ensureGatewayChannel(
  store: MaidStore,
  event: MaidGatewayEvent,
): Promise<MaidChannel> {
  const existing = await store.getChannel(event.channel_id);
  if (existing) {
    const name = event.channel_name.trim() || existing.name;
    if (
      existing.name !== name ||
      existing.guild_id !== event.guild_id ||
      existing.is_dm !== event.is_dm ||
      existing.is_thread !== event.is_thread
    ) {
      const updated: MaidChannel = {
        ...existing,
        guild_id: event.guild_id,
        name,
        is_dm: event.is_dm,
        is_thread: event.is_thread,
      };
      await store.upsertChannel(updated);
      return (await store.getChannel(event.channel_id)) ?? updated;
    }
    return existing;
  }

  const created: MaidChannel = {
    id: event.channel_id,
    guild_id: event.guild_id,
    name: event.channel_name.trim() || (event.is_dm ? "DM" : event.channel_id),
    is_dm: event.is_dm,
    is_thread: event.is_thread,
    last_message_id: startingMaidCursor(undefined),
    mode: "on",
    cooldown_ms: null,
    last_wake_at: null,
    consecutive_maid_replies: 0,
    last_human_at: null,
  };
  await store.upsertChannel(created);
  return created;
}

export async function ingestGatewayEvent(
  deps: MaidIngestDeps,
  event: MaidGatewayEvent,
): Promise<{ accepted: boolean; duplicate: boolean; ignored: boolean }> {
  if (event.author.bot) {
    return { accepted: false, duplicate: false, ignored: true };
  }

  const nowMs = (deps.now ?? (() => Date.now()))();
  const owners = parseAllowlist(deps.env.HUMAN_DISCORD_USER_IDS);
  const config = await deps.store.getConfigMap();
  const maidUserId =
    deps.env.DISCORD_MAID_BOT_USER_ID?.trim() ||
    config.maid_bot_user_id ||
    DEFAULT_MAID_BOT_USER_ID;

  if (event.guild_id) {
    await deps.store.upsertGuild({
      id: event.guild_id,
      name: event.guild_name ?? "",
    });
  }

  const channel = await ensureGatewayChannel(deps.store, event);
  if (event.is_dm) {
    await deps.store.upsertDmUser(event.author.id, event.channel_id);
  }

  let replyAuthorId = event.reply_author_id;
  if (!replyAuthorId && event.reply_to) {
    replyAuthorId =
      (await deps.store.getMessage(event.reply_to))?.author_id ?? null;
  }

  const observed = observeMessage(
    {
      id: event.id,
      channel_id: event.channel_id,
      content: event.content,
      timestamp: event.timestamp,
      author: event.author,
      mentions: event.mentions,
      message_reference: event.reply_to
        ? { message_id: event.reply_to }
        : null,
      referenced_message: event.reply_to
        ? {
            id: event.reply_to,
            author: replyAuthorId ? { id: replyAuthorId } : undefined,
          }
        : null,
    },
    channel,
    maidUserId,
    owners,
    replyAuthorId,
  );
  if (!observed) {
    return { accepted: false, duplicate: false, ignored: true };
  }

  const inserted = await deps.store.insertMessage(observed);
  if (
    !channel.last_message_id ||
    compareSnowflakes(event.id, channel.last_message_id) > 0
  ) {
    await deps.store.setChannelCursor(channel.id, event.id);
  }

  if (!inserted) {
    return { accepted: true, duplicate: true, ignored: false };
  }

  if (!observed.is_bot && channel.consecutive_maid_replies !== 0) {
    await deps.store.resetConsecutiveReplies(channel.id);
  }

  await maybeWakeChannel(
    deps,
    channel,
    [observed],
    event.guild_name,
    nowMs,
    config,
  );
  return { accepted: true, duplicate: false, ignored: false };
}

export function parseGatewayEvent(body: Record<string, unknown>): MaidGatewayEvent | null {
  const author = body.author;
  if (!author || typeof author !== "object") return null;
  const authorRecord = author as Record<string, unknown>;
  if (typeof body.id !== "string" || typeof body.channel_id !== "string") {
    return null;
  }
  if (typeof authorRecord.id !== "string") return null;

  const mentions = Array.isArray(body.mentions)
    ? body.mentions
        .filter((item): item is { id: string } =>
          Boolean(item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"),
        )
        .map((item) => ({ id: item.id }))
    : [];

  return {
    id: body.id,
    channel_id: body.channel_id,
    guild_id: typeof body.guild_id === "string" ? body.guild_id : null,
    guild_name: typeof body.guild_name === "string" ? body.guild_name : null,
    channel_name: typeof body.channel_name === "string" ? body.channel_name : "",
    is_dm: Boolean(body.is_dm),
    is_thread: Boolean(body.is_thread),
    content: typeof body.content === "string" ? body.content : "",
    timestamp:
      typeof body.timestamp === "string"
        ? body.timestamp
        : new Date().toISOString(),
    author: {
      id: authorRecord.id,
      username:
        typeof authorRecord.username === "string"
          ? authorRecord.username
          : undefined,
      global_name:
        typeof authorRecord.global_name === "string"
          ? authorRecord.global_name
          : null,
      bot: Boolean(authorRecord.bot),
    },
    mentions,
    reply_to: typeof body.reply_to === "string" ? body.reply_to : null,
    reply_author_id:
      typeof body.reply_author_id === "string" ? body.reply_author_id : null,
  };
}
