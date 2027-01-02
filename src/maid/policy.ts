import { DISCORD_EMPTY_CHANNEL_CURSOR, parseStoredUtcMs } from "../policy";
import type {
  MaidChannel,
  MaidDiscordMessage,
  MaidLoggedMessage,
  MaidObservedMessage,
  MaidRuntimeConfig,
  MaidWakeEvent,
  MaidWakePayload,
  MaidWakePayloadMessage,
} from "./types";

export const DEFAULT_MAID_BOT_USER_ID = "687197848978063377";
export const MAID_POLL_INTERVAL_MS = 10_000;
export const MAID_POLL_GATEWAY_INTERVAL_MS = 60_000;
export const MAID_GATEWAY_HEARTBEAT_FRESH_MS = 90_000;
export const MAID_GATEWAY_HEARTBEAT_KEY = "gateway_heartbeat_at_ms";
export const MAID_GUILD_REFRESH_MS = 5 * 60_000;
export const MAID_THREAD_REFRESH_MS = 60_000;
export const MAID_CONTEXT_MESSAGE_LIMIT = 15;
export const MAID_WAKE_CONTENT_MAX = 400;
export const MAID_WAKE_TIMEOUT_MS = 4_000;
export const MAID_MESSAGE_LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAID_DISCORD_MESSAGE_MAX = 2000;
export const DEFAULT_MAID_CONFIG: MaidRuntimeConfig = {
  enabled: true,
  ambientCooldownMs: 180_000,
  hourlyWakeCap: 30,
  consecutiveReplyLimit: 3,
  turnTtlMs: 900_000,
};

export const DISCORD_CHANNEL_GUILD_TEXT = 0;
export const DISCORD_CHANNEL_DM = 1;
export const DISCORD_CHANNEL_GUILD_ANNOUNCEMENT = 5;
export const DISCORD_CHANNEL_ANNOUNCEMENT_THREAD = 10;
export const DISCORD_CHANNEL_PUBLIC_THREAD = 11;
export const DISCORD_CHANNEL_PRIVATE_THREAD = 12;

export function isPollableGuildTextChannel(type: number): boolean {
  return (
    type === DISCORD_CHANNEL_GUILD_TEXT ||
    type === DISCORD_CHANNEL_GUILD_ANNOUNCEMENT
  );
}

export function isThreadChannel(type: number): boolean {
  return (
    type === DISCORD_CHANNEL_ANNOUNCEMENT_THREAD ||
    type === DISCORD_CHANNEL_PUBLIC_THREAD ||
    type === DISCORD_CHANNEL_PRIVATE_THREAD
  );
}

export function compareSnowflakes(a: string, b: string): number {
  const left = BigInt(a);
  const right = BigInt(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function snowflakeGreater(a: string, b: string): boolean {
  return compareSnowflakes(a, b) > 0;
}

export function channelHasNewMessages(
  storedCursor: string | null,
  discordLastMessageId: string | null | undefined,
): boolean {
  if (!storedCursor) return false;
  if (!discordLastMessageId) return false;
  return snowflakeGreater(discordLastMessageId, storedCursor);
}

export function startingMaidCursor(
  lastMessageId: string | null | undefined,
): string {
  return lastMessageId && lastMessageId !== DISCORD_EMPTY_CHANNEL_CURSOR
    ? lastMessageId
    : DISCORD_EMPTY_CHANNEL_CURSOR;
}

export function maidDisplayName(user: {
  username?: string;
  global_name?: string | null;
}): string {
  const globalName = user.global_name?.trim();
  if (globalName) return globalName;
  const username = user.username?.trim();
  return username || "unknown";
}

export function isBotAuthor(message: MaidDiscordMessage): boolean {
  return Boolean(message.author?.bot);
}

export function maidMentioned(
  message: MaidDiscordMessage,
  maidUserId: string,
): boolean {
  if (message.mentions?.some((user) => user.id === maidUserId)) return true;
  const content = message.content ?? "";
  return (
    content.includes(`<@${maidUserId}>`) || content.includes(`<@!${maidUserId}>`)
  );
}

export function replyTargetId(message: MaidDiscordMessage): string | null {
  return (
    message.referenced_message?.id ??
    message.message_reference?.message_id ??
    null
  );
}

export function isReplyToMaid(
  message: MaidDiscordMessage,
  maidUserId: string,
  referencedAuthorId?: string | null,
): boolean {
  if (message.referenced_message?.author?.id === maidUserId) return true;
  if (referencedAuthorId && referencedAuthorId === maidUserId) return true;
  return false;
}

export function classifyWakeEvent(input: {
  isDm: boolean;
  isBot: boolean;
  mentioned: boolean;
  replyToMaid: boolean;
}): MaidWakeEvent | null {
  if (input.isBot) return null;
  if (input.isDm || input.mentioned || input.replyToMaid) return "direct";
  return "ambient";
}

export function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
): number {
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

export function mergeMaidConfig(
  stored: Partial<Record<string, string>>,
  env: {
    MAID_AMBIENT_COOLDOWN_MS?: string;
    MAID_HOURLY_WAKE_CAP?: string;
    MAID_CONSECUTIVE_REPLY_LIMIT?: string;
    MAID_TURN_TTL_MS?: string;
  },
): MaidRuntimeConfig {
  const enabledRaw = stored.enabled;
  return {
    enabled: enabledRaw === undefined ? true : enabledRaw !== "0",
    ambientCooldownMs: parsePositiveInt(
      stored.ambient_cooldown_ms ?? env.MAID_AMBIENT_COOLDOWN_MS,
      DEFAULT_MAID_CONFIG.ambientCooldownMs,
    ),
    hourlyWakeCap: parsePositiveInt(
      stored.hourly_wake_cap ?? env.MAID_HOURLY_WAKE_CAP,
      DEFAULT_MAID_CONFIG.hourlyWakeCap,
    ),
    consecutiveReplyLimit: parsePositiveInt(
      stored.consecutive_reply_limit ?? env.MAID_CONSECUTIVE_REPLY_LIMIT,
      DEFAULT_MAID_CONFIG.consecutiveReplyLimit,
    ),
    turnTtlMs: parsePositiveInt(
      stored.turn_ttl_ms ?? env.MAID_TURN_TTL_MS,
      DEFAULT_MAID_CONFIG.turnTtlMs,
    ),
  };
}

export function channelCooldownMs(
  channel: Pick<MaidChannel, "cooldown_ms">,
  config: MaidRuntimeConfig,
): number {
  return channel.cooldown_ms && channel.cooldown_ms > 0
    ? channel.cooldown_ms
    : config.ambientCooldownMs;
}

export function cooldownElapsed(
  lastWakeAt: string | null,
  cooldownMs: number,
  nowMs: number,
): boolean {
  if (!lastWakeAt) return true;
  const lastMs = parseStoredUtcMs(lastWakeAt);
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs >= cooldownMs;
}

export function consecutiveLimitReached(
  consecutive: number,
  limit: number,
): boolean {
  return consecutive >= limit;
}

export type ChannelWakeDecision =
  | { wake: false; reason: string }
  | { wake: true; event: MaidWakeEvent; trigger: MaidLoggedMessage };

export function decideChannelWake(input: {
  channel: MaidChannel;
  newMessages: MaidObservedMessage[];
  pendingTurn: boolean;
  hourlyWakes: number;
  config: MaidRuntimeConfig;
  nowMs: number;
}): ChannelWakeDecision {
  if (!input.config.enabled) return { wake: false, reason: "disabled" };
  if (input.channel.mode === "off") return { wake: false, reason: "channel_off" };
  if (input.pendingTurn) return { wake: false, reason: "pending_turn" };
  if (input.hourlyWakes >= input.config.hourlyWakeCap) {
    return { wake: false, reason: "hourly_cap" };
  }
  if (
    consecutiveLimitReached(
      input.channel.consecutive_maid_replies,
      input.config.consecutiveReplyLimit,
    )
  ) {
    return { wake: false, reason: "consecutive_limit" };
  }

  const humans = input.newMessages.filter((message) => !message.is_bot);
  if (humans.length === 0) return { wake: false, reason: "no_human" };

  const direct = [...humans]
    .reverse()
    .find(
      (message) =>
        classifyWakeEvent({
          isDm: input.channel.is_dm,
          isBot: message.is_bot,
          mentioned: message.mentioned_maid,
          replyToMaid: message.reply_to_maid,
        }) === "direct",
    );

  if (direct) {
    return { wake: true, event: "direct", trigger: direct };
  }

  if (input.channel.is_dm) {
    const trigger = humans.at(-1);
    if (!trigger) return { wake: false, reason: "no_human" };
    return { wake: true, event: "direct", trigger };
  }

  const cooldownMs = channelCooldownMs(input.channel, input.config);
  if (!cooldownElapsed(input.channel.last_wake_at, cooldownMs, input.nowMs)) {
    return { wake: false, reason: "cooldown" };
  }

  const trigger = humans.at(-1);
  if (!trigger) return { wake: false, reason: "no_human" };
  return { wake: true, event: "ambient", trigger };
}

export function truncateWakeContent(
  content: string,
  max = MAID_WAKE_CONTENT_MAX,
): string {
  if (content.length <= max) return content;
  return `${content.slice(0, Math.max(0, max - 1))}…`;
}

export function toWakePayloadMessage(
  message: MaidLoggedMessage,
): MaidWakePayloadMessage {
  return {
    id: message.id,
    author_id: message.author_id,
    author_name: message.author_name,
    is_owner: message.is_owner,
    is_bot: message.is_bot,
    content: truncateWakeContent(message.content),
    reply_to: message.reply_to,
    timestamp: message.created_at,
  };
}

export function buildWakePayload(input: {
  event: MaidWakeEvent;
  turnId: string;
  guild: { id: string; name: string } | null;
  channel: MaidChannel;
  triggerMessageId: string;
  messages: MaidLoggedMessage[];
  replyEndpoint: string;
}): MaidWakePayload {
  return {
    event: input.event,
    turn_id: input.turnId,
    guild: input.guild,
    channel: {
      id: input.channel.id,
      name: input.channel.name,
      is_dm: input.channel.is_dm,
      is_thread: input.channel.is_thread,
    },
    trigger_message_id: input.triggerMessageId,
    messages: input.messages
      .slice(-MAID_CONTEXT_MESSAGE_LIMIT)
      .map(toWakePayloadMessage),
    reply_endpoint: input.replyEndpoint,
  };
}

export function splitDiscordContent(
  content: string,
  max = MAID_DISCORD_MESSAGE_MAX,
): string[] {
  const text = content.trim();
  if (!text) return [];
  if (text.length <= max) return [text];

  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < Math.floor(max * 0.5)) cut = rest.lastIndexOf(" ", max);
    if (cut < Math.floor(max * 0.5)) cut = max;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

export function maidAllowedMentions(repliedUserId: string | null): {
  parse: [];
  users: string[];
  replied_user: boolean;
} {
  return {
    parse: [],
    users: repliedUserId ? [repliedUserId] : [],
    replied_user: Boolean(repliedUserId),
  };
}

export function replyEndpointFromBase(baseUrl: string | undefined): string {
  const trimmed = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return "/maid/reply";
  return `${trimmed}/maid/reply`;
}

export function isoFromMs(ms: number): string {
  return new Date(ms).toISOString();
}

export function gatewayHeartbeatFresh(
  heartbeatAtMs: string | undefined,
  nowMs: number,
  freshMs = MAID_GATEWAY_HEARTBEAT_FRESH_MS,
): boolean {
  const at = Number(heartbeatAtMs ?? 0);
  if (!Number.isFinite(at) || at <= 0) return false;
  return nowMs - at < freshMs;
}

export function maidPollIntervalMs(heartbeatFresh: boolean): number {
  return heartbeatFresh ? MAID_POLL_GATEWAY_INTERVAL_MS : MAID_POLL_INTERVAL_MS;
}

export function parseDmUserIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}
