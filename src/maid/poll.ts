import { parseAllowlist } from "../policy";
import type { Env } from "../types";
import { DiscordRateLimitError } from "./rate-limit";
import type { MaidDiscordApi } from "./discord";
import {
  buildWakePayload,
  channelHasNewMessages,
  compareSnowflakes,
  decideChannelWake,
  DEFAULT_MAID_BOT_USER_ID,
  isBotAuthor,
  isPollableGuildTextChannel,
  isReplyToMaid,
  isThreadChannel,
  isoFromMs,
  maidDisplayName,
  maidMentioned,
  MAID_CONTEXT_MESSAGE_LIMIT,
  MAID_GUILD_REFRESH_MS,
  MAID_THREAD_REFRESH_MS,
  mergeMaidConfig,
  parseDmUserIds,
  replyEndpointFromBase,
  replyTargetId,
  startingMaidCursor,
} from "./policy";
import type { MaidStore } from "./store";
import type {
  MaidChannel,
  MaidDiscordChannel,
  MaidDiscordMessage,
  MaidDmUser,
  MaidObservedMessage,
} from "./types";
import { postMaidWake } from "./wake";

export type MaidPollDeps = {
  env: Env;
  store: MaidStore;
  discord: MaidDiscordApi;
  now?: () => number;
  wake?: typeof postMaidWake;
  tick?: MaidTickState;
};

const MAID_MAINTENANCE_INTERVAL_MS = 60_000;

type MaidTickState = {
  config: Record<string, string>;
  channels: Map<string, MaidChannel>;
  dmUsers: MaidDmUser[];
};

function channelMetadataChanged(
  existing: MaidChannel,
  raw: MaidDiscordChannel,
  guildId: string | null,
  flags: { isDm: boolean; isThread: boolean },
): boolean {
  const name = raw.name?.trim() || existing.name;
  return (
    (guildId ?? existing.guild_id) !== existing.guild_id ||
    name !== existing.name ||
    flags.isDm !== existing.is_dm ||
    flags.isThread !== existing.is_thread
  );
}

function observeMessage(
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

async function resolveMaidUserId(
  store: MaidStore,
  discord: MaidDiscordApi,
  env: Env,
  config: Record<string, string>,
): Promise<string> {
  const configured = env.DISCORD_MAID_BOT_USER_ID?.trim();
  if (configured) return configured;
  const cached = config.maid_bot_user_id;
  if (cached) return cached;
  const self = await discord.getSelf();
  await store.setConfig("maid_bot_user_id", self.id);
  config.maid_bot_user_id = self.id;
  return self.id || DEFAULT_MAID_BOT_USER_ID;
}

async function refreshGuildsIfNeeded(
  store: MaidStore,
  discord: MaidDiscordApi,
  nowMs: number,
  state: MaidTickState,
): Promise<Array<{ id: string; name: string }>> {
  const last = Number(state.config.guilds_refreshed_at_ms ?? 0);
  const cached = await store.listGuilds();
  if (cached.length > 0 && nowMs - last < MAID_GUILD_REFRESH_MS) {
    return cached;
  }
  const guilds = await discord.listGuilds();
  const cachedById = new Map(cached.map((guild) => [guild.id, guild]));
  for (const guild of guilds) {
    const name = guild.name ?? "";
    const previous = cachedById.get(guild.id);
    if (!previous || previous.name !== name) {
      await store.upsertGuild({ id: guild.id, name });
    }
  }
  if (state.config.guilds_refreshed_at_ms !== String(nowMs)) {
    await store.setConfig("guilds_refreshed_at_ms", String(nowMs));
    state.config.guilds_refreshed_at_ms = String(nowMs);
  }
  return guilds.map((guild) => ({ id: guild.id, name: guild.name ?? "" }));
}

function channelFromDiscord(
  raw: MaidDiscordChannel,
  guildId: string | null,
  flags: { isDm: boolean; isThread: boolean },
): MaidChannel {
  return {
    id: raw.id,
    guild_id: guildId,
    name: raw.name?.trim() || (flags.isDm ? "DM" : raw.id),
    is_dm: flags.isDm,
    is_thread: flags.isThread,
    last_message_id: startingMaidCursor(raw.last_message_id),
    mode: "on",
    cooldown_ms: null,
    last_wake_at: null,
    consecutive_maid_replies: 0,
    last_human_at: null,
  };
}

async function ensureChannelCursor(
  store: MaidStore,
  raw: MaidDiscordChannel,
  guildId: string | null,
  flags: { isDm: boolean; isThread: boolean },
  channels: Map<string, MaidChannel>,
): Promise<{ channel: MaidChannel; firstSight: boolean }> {
  const existing = channels.get(raw.id) ?? (await store.getChannel(raw.id));
  if (!existing) {
    const created = channelFromDiscord(raw, guildId, flags);
    await store.upsertChannel(created);
    channels.set(created.id, created);
    return { channel: created, firstSight: true };
  }

  if (!channelMetadataChanged(existing, raw, guildId, flags)) {
    channels.set(existing.id, existing);
    return { channel: existing, firstSight: false };
  }

  const updated: MaidChannel = {
    ...existing,
    guild_id: guildId ?? existing.guild_id,
    name: raw.name?.trim() || existing.name,
    is_dm: flags.isDm,
    is_thread: flags.isThread,
  };
  await store.upsertChannel(updated);
  channels.set(updated.id, updated);
  return { channel: updated, firstSight: false };
}

async function ingestChannelMessages(
  deps: MaidPollDeps,
  channel: MaidChannel,
  afterId: string,
  maidUserId: string,
  owners: Set<string>,
): Promise<MaidObservedMessage[]> {
  const fetched = await deps.discord.listMessagesAfter(channel.id, afterId, 50);
  const ordered = [...fetched].sort((a, b) => compareSnowflakes(a.id, b.id));
  const observed: MaidObservedMessage[] = [];
  let lastId = afterId;

  for (const message of ordered) {
    lastId = message.id;
    const replyId = replyTargetId(message);
    let replyAuthorId: string | null =
      message.referenced_message?.author?.id ?? null;
    if (!replyAuthorId && replyId) {
      replyAuthorId = (await deps.store.getMessage(replyId))?.author_id ?? null;
    }
    const row = observeMessage(
      message,
      channel,
      maidUserId,
      owners,
      replyAuthorId,
    );
    if (!row) continue;
    const inserted = await deps.store.insertMessage(row);
    if (!inserted) continue;
    observed.push(row);
    if (!row.is_bot && channel.consecutive_maid_replies !== 0) {
      await deps.store.resetConsecutiveReplies(channel.id);
      channel.consecutive_maid_replies = 0;
    }
  }

  if (lastId !== afterId) {
    await deps.store.setChannelCursor(channel.id, lastId);
    channel.last_message_id = lastId;
    deps.tick?.channels.set(channel.id, channel);
  }
  return observed;
}

async function maybeWakeChannel(
  deps: MaidPollDeps,
  channel: MaidChannel,
  newMessages: MaidObservedMessage[],
  guildName: string | null,
  nowMs: number,
): Promise<void> {
  const config = mergeMaidConfig(
    deps.tick?.config ?? (await deps.store.getConfigMap()),
    deps.env,
  );
  const nowIso = isoFromMs(nowMs);
  const pending = await deps.store.getPendingTurnForChannel(channel.id, nowIso);
  const hourAgo = isoFromMs(nowMs - 60 * 60 * 1000);
  const hourlyWakes = await deps.store.countTurnsSince(hourAgo);
  const fresh = deps.tick?.channels.get(channel.id) ?? channel;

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

  if (decision.event === "direct") {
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

async function pollOneChannel(
  deps: MaidPollDeps,
  raw: MaidDiscordChannel,
  guildId: string | null,
  guildName: string | null,
  flags: { isDm: boolean; isThread: boolean },
  maidUserId: string,
  owners: Set<string>,
  nowMs: number,
): Promise<void> {
  const { channel, firstSight } = await ensureChannelCursor(
    deps.store,
    raw,
    guildId,
    flags,
    deps.tick?.channels ?? new Map(),
  );
  if (firstSight) return;
  if (!channel.last_message_id) {
    await deps.store.setChannelCursor(
      channel.id,
      startingMaidCursor(raw.last_message_id),
    );
    return;
  }
  if (!channelHasNewMessages(channel.last_message_id, raw.last_message_id)) {
    return;
  }

  const observed = await ingestChannelMessages(
    deps,
    channel,
    channel.last_message_id,
    maidUserId,
    owners,
  );
  if (observed.length === 0) {
    if (raw.last_message_id) {
      await deps.store.setChannelCursor(channel.id, raw.last_message_id);
    }
    return;
  }
  await maybeWakeChannel(deps, channel, observed, guildName, nowMs);
}

async function pollGuild(
  deps: MaidPollDeps,
  guild: { id: string; name: string },
  maidUserId: string,
  owners: Set<string>,
  nowMs: number,
): Promise<void> {
  const channels = await deps.discord.listGuildChannels(guild.id);
  for (const raw of channels) {
    if (!isPollableGuildTextChannel(raw.type)) continue;
    try {
      await pollOneChannel(
        deps,
        raw,
        guild.id,
        guild.name,
        { isDm: false, isThread: false },
        maidUserId,
        owners,
        nowMs,
      );
    } catch (error) {
      if (error instanceof DiscordRateLimitError) throw error;
      console.error("maid channel poll failed", raw.id, error);
    }
  }

  const threadKey = `threads_refreshed_at_ms:${guild.id}`;
  const lastThreads = Number(deps.tick?.config[threadKey] ?? 0);
  if (nowMs - lastThreads < MAID_THREAD_REFRESH_MS) return;

  const threads = await deps.discord.listActiveThreads(guild.id);
  await deps.store.setConfig(threadKey, String(nowMs));
  if (deps.tick) deps.tick.config[threadKey] = String(nowMs);
  for (const raw of threads) {
    if (!isThreadChannel(raw.type) && raw.type !== 0) continue;
    try {
      await pollOneChannel(
        deps,
        raw,
        guild.id,
        guild.name,
        { isDm: false, isThread: true },
        maidUserId,
        owners,
        nowMs,
      );
    } catch (error) {
      if (error instanceof DiscordRateLimitError) throw error;
      console.error("maid thread poll failed", raw.id, error);
    }
  }
}

async function pollDms(
  deps: MaidPollDeps,
  maidUserId: string,
  owners: Set<string>,
  nowMs: number,
): Promise<void> {
  const dmUsers = deps.tick?.dmUsers ?? (await deps.store.listDmUsers());
  const dmByUser = new Map(dmUsers.map((row) => [row.user_id, row] as const));
  const configured = new Set([
    ...dmByUser.keys(),
    ...parseDmUserIds(deps.env.MAID_DM_USER_IDS),
  ]);

  for (const userId of configured) {
    try {
      const known = dmByUser.get(userId);
      let channel: MaidDiscordChannel;
      if (known?.channel_id) {
        channel = await deps.discord.getChannel(known.channel_id);
      } else {
        channel = await deps.discord.openDm(userId);
        if (known?.channel_id !== channel.id) {
          await deps.store.upsertDmUser(userId, channel.id);
        }
        dmByUser.set(userId, { user_id: userId, channel_id: channel.id });
      }
      if (channel.last_message_id == null) {
        channel = await deps.discord.getChannel(channel.id);
      }
      await pollOneChannel(
        deps,
        channel,
        null,
        null,
        { isDm: true, isThread: false },
        maidUserId,
        owners,
        nowMs,
      );
    } catch (error) {
      if (error instanceof DiscordRateLimitError) throw error;
      console.error("maid dm poll failed", userId, error);
    }
  }
}

export async function runMaidPollTick(deps: MaidPollDeps): Promise<void> {
  if (!deps.env.DISCORD_MAID_BOT_TOKEN) return;
  const now = deps.now ?? (() => Date.now());
  const nowMs = now();
  const owners = parseAllowlist(deps.env.HUMAN_DISCORD_USER_IDS);

  const config = await deps.store.getConfigMap();
  const tick: MaidTickState = {
    config,
    channels: new Map(
      (await deps.store.listChannels()).map((channel) => [channel.id, channel]),
    ),
    dmUsers: await deps.store.listDmUsers(),
  };
  const tickDeps: MaidPollDeps = { ...deps, tick };

  const lastMaintenance = Number(config.last_maintenance_at_ms ?? 0);
  if (nowMs - lastMaintenance >= MAID_MAINTENANCE_INTERVAL_MS) {
    await deps.store.expireTurns(isoFromMs(nowMs));
    await deps.store.pruneMessagesOlderThanDays(7);
    await deps.store.setConfig("last_maintenance_at_ms", String(nowMs));
    tick.config.last_maintenance_at_ms = String(nowMs);
  }

  const maidUserId = await resolveMaidUserId(
    deps.store,
    deps.discord,
    deps.env,
    tick.config,
  );
  const guilds = await refreshGuildsIfNeeded(
    deps.store,
    deps.discord,
    nowMs,
    tick,
  );

  for (const guild of guilds) {
    try {
      await pollGuild(tickDeps, guild, maidUserId, owners, nowMs);
    } catch (error) {
      if (error instanceof DiscordRateLimitError) throw error;
      console.error("maid guild poll failed", guild.id, error);
    }
  }

  await pollDms(tickDeps, maidUserId, owners, nowMs);
}

export function maidPollBlockedUntil(discord: MaidDiscordApi): number {
  return discord.blockedUntilMs();
}
