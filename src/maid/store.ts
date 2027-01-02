import type {
  MaidChannel,
  MaidChannelMode,
  MaidDmUser,
  MaidGuild,
  MaidLoggedMessage,
  MaidTurn,
  MaidTurnStatus,
  MaidWakeEvent,
} from "./types";

export type MaidStore = {
  getConfigMap(): Promise<Record<string, string>>;
  setConfig(key: string, value: string): Promise<void>;
  listGuilds(): Promise<MaidGuild[]>;
  upsertGuild(guild: MaidGuild): Promise<void>;
  getChannel(channelId: string): Promise<MaidChannel | null>;
  listChannels(): Promise<MaidChannel[]>;
  upsertChannel(channel: MaidChannel): Promise<void>;
  setChannelCursor(channelId: string, lastMessageId: string): Promise<void>;
  setChannelMode(channelId: string, mode: MaidChannelMode): Promise<void>;
  markChannelWake(channelId: string, atIso: string): Promise<void>;
  resetConsecutiveReplies(channelId: string): Promise<void>;
  incrementConsecutiveReplies(channelId: string): Promise<void>;
  insertMessage(message: MaidLoggedMessage): Promise<boolean>;
  getMessage(messageId: string): Promise<MaidLoggedMessage | null>;
  listRecentMessages(
    channelId: string,
    limit: number,
  ): Promise<MaidLoggedMessage[]>;
  pruneMessagesOlderThanDays(days: number): Promise<void>;
  insertTurn(turn: MaidTurn): Promise<boolean>;
  getTurn(turnId: string): Promise<MaidTurn | null>;
  getTurnByTrigger(triggerMessageId: string): Promise<MaidTurn | null>;
  getPendingTurnForChannel(channelId: string, nowIso: string): Promise<MaidTurn | null>;
  updateTurnWake(
    turnId: string,
    result: { ok: boolean; status: number | null; error: string | null },
  ): Promise<void>;
  closeTurn(
    turnId: string,
    status: Exclude<MaidTurnStatus, "pending">,
    closedAtIso: string,
  ): Promise<boolean>;
  expireTurns(nowIso: string): Promise<void>;
  countTurnsSince(sinceIso: string): Promise<number>;
  listDmUsers(): Promise<MaidDmUser[]>;
  upsertDmUser(userId: string, channelId: string | null): Promise<void>;
};


function asBool(value: unknown): boolean {
  return Number(value) === 1;
}

function mapChannel(row: Record<string, unknown>): MaidChannel {
  return {
    id: String(row.id),
    guild_id: row.guild_id ? String(row.guild_id) : null,
    name: String(row.name ?? ""),
    is_dm: asBool(row.is_dm),
    is_thread: asBool(row.is_thread),
    last_message_id: row.last_message_id ? String(row.last_message_id) : null,
    mode: row.mode === "off" ? "off" : "on",
    cooldown_ms:
      row.cooldown_ms == null || row.cooldown_ms === ""
        ? null
        : Number(row.cooldown_ms),
    last_wake_at: row.last_wake_at ? String(row.last_wake_at) : null,
    consecutive_maid_replies: Number(row.consecutive_maid_replies ?? 0),
    last_human_at: row.last_human_at ? String(row.last_human_at) : null,
  };
}

function mapTurn(row: Record<string, unknown>): MaidTurn {
  const status = String(row.status);
  return {
    id: String(row.id),
    channel_id: String(row.channel_id),
    guild_id: row.guild_id ? String(row.guild_id) : null,
    trigger_message_id: String(row.trigger_message_id),
    event: row.event === "direct" ? "direct" : "ambient",
    status:
      status === "replied" || status === "skipped" || status === "expired"
        ? status
        : "pending",
    wake_ok: row.wake_ok == null ? null : asBool(row.wake_ok),
    wake_status: row.wake_status == null ? null : Number(row.wake_status),
    wake_error: row.wake_error ? String(row.wake_error) : null,
    created_at: String(row.created_at ?? ""),
    expires_at: String(row.expires_at ?? ""),
    closed_at: row.closed_at ? String(row.closed_at) : null,
  };
}

function mapMessage(row: Record<string, unknown>): MaidLoggedMessage {
  return {
    id: String(row.id),
    channel_id: String(row.channel_id),
    guild_id: row.guild_id ? String(row.guild_id) : null,
    author_id: String(row.author_id),
    author_name: String(row.author_name),
    is_bot: asBool(row.is_bot),
    is_owner: asBool(row.is_owner),
    content: String(row.content ?? ""),
    reply_to: row.reply_to ? String(row.reply_to) : null,
    created_at: String(row.created_at ?? ""),
  };
}

export class D1MaidStore implements MaidStore {
  constructor(private readonly db: D1Database) {}

  async getConfigMap(): Promise<Record<string, string>> {
    const { results } = await this.db
      .prepare("SELECT key, value FROM maid_config")
      .all<{ key: string; value: string }>();
    const out: Record<string, string> = {};
    for (const row of results ?? []) out[row.key] = row.value;
    return out;
  }

  async setConfig(key: string, value: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO maid_config (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value
         WHERE maid_config.value != excluded.value`,
      )
      .bind(key, value)
      .run();
  }

  async listGuilds(): Promise<MaidGuild[]> {
    const { results } = await this.db
      .prepare("SELECT id, name FROM maid_guilds ORDER BY name")
      .all<MaidGuild>();
    return results ?? [];
  }

  async upsertGuild(guild: MaidGuild): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO maid_guilds (id, name, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = datetime('now')
         WHERE maid_guilds.name != excluded.name`,
      )
      .bind(guild.id, guild.name)
      .run();
  }

  async getChannel(channelId: string): Promise<MaidChannel | null> {
    const row = await this.db
      .prepare("SELECT * FROM maid_channels WHERE id = ?")
      .bind(channelId)
      .first<Record<string, unknown>>();
    return row ? mapChannel(row) : null;
  }

  async listChannels(): Promise<MaidChannel[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM maid_channels")
      .all<Record<string, unknown>>();
    return (results ?? []).map(mapChannel);
  }

  async upsertChannel(channel: MaidChannel): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO maid_channels (
            id, guild_id, name, is_dm, is_thread, last_message_id, mode,
            cooldown_ms, last_wake_at, consecutive_maid_replies, last_human_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
           guild_id = excluded.guild_id,
           name = excluded.name,
           is_dm = excluded.is_dm,
           is_thread = excluded.is_thread,
           last_message_id = COALESCE(maid_channels.last_message_id, excluded.last_message_id),
           updated_at = datetime('now')
         WHERE maid_channels.guild_id IS NOT excluded.guild_id
            OR maid_channels.name != excluded.name
            OR maid_channels.is_dm != excluded.is_dm
            OR maid_channels.is_thread != excluded.is_thread
            OR (maid_channels.last_message_id IS NULL AND excluded.last_message_id IS NOT NULL)`,
      )
      .bind(
        channel.id,
        channel.guild_id,
        channel.name,
        channel.is_dm ? 1 : 0,
        channel.is_thread ? 1 : 0,
        channel.last_message_id,
        channel.mode,
        channel.cooldown_ms,
        channel.last_wake_at,
        channel.consecutive_maid_replies,
        channel.last_human_at,
      )
      .run();
  }

  async setChannelCursor(
    channelId: string,
    lastMessageId: string,
  ): Promise<void> {
    await this.db
      .prepare(
        "UPDATE maid_channels SET last_message_id = ?, updated_at = datetime('now') WHERE id = ?",
      )
      .bind(lastMessageId, channelId)
      .run();
  }

  async setChannelMode(
    channelId: string,
    mode: MaidChannelMode,
  ): Promise<void> {
    await this.db
      .prepare(
        "UPDATE maid_channels SET mode = ?, updated_at = datetime('now') WHERE id = ?",
      )
      .bind(mode, channelId)
      .run();
  }

  async markChannelWake(channelId: string, atIso: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE maid_channels SET last_wake_at = ?, updated_at = datetime('now') WHERE id = ?",
      )
      .bind(atIso, channelId)
      .run();
  }

  async resetConsecutiveReplies(channelId: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE maid_channels SET consecutive_maid_replies = 0, last_human_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND consecutive_maid_replies != 0",
      )
      .bind(channelId)
      .run();
  }

  async incrementConsecutiveReplies(channelId: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE maid_channels SET consecutive_maid_replies = consecutive_maid_replies + 1, updated_at = datetime('now') WHERE id = ?",
      )
      .bind(channelId)
      .run();
  }

  async insertMessage(message: MaidLoggedMessage): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT OR IGNORE INTO maid_messages (
           id, channel_id, guild_id, author_id, author_name, is_bot, is_owner,
           content, reply_to, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        message.id,
        message.channel_id,
        message.guild_id,
        message.author_id,
        message.author_name,
        message.is_bot ? 1 : 0,
        message.is_owner ? 1 : 0,
        message.content,
        message.reply_to,
        message.created_at,
      )
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  async getMessage(messageId: string): Promise<MaidLoggedMessage | null> {
    const row = await this.db
      .prepare("SELECT * FROM maid_messages WHERE id = ?")
      .bind(messageId)
      .first<Record<string, unknown>>();
    return row ? mapMessage(row) : null;
  }

  async listRecentMessages(
    channelId: string,
    limit: number,
  ): Promise<MaidLoggedMessage[]> {
    const { results } = await this.db
      .prepare(
        `SELECT * FROM maid_messages WHERE channel_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(channelId, limit)
      .all<Record<string, unknown>>();
    return (results ?? []).map(mapMessage).reverse();
  }

  async pruneMessagesOlderThanDays(days: number): Promise<void> {
    await this.db
      .prepare(
        "DELETE FROM maid_messages WHERE logged_at < datetime('now', ?)",
      )
      .bind(`-${Math.max(1, Math.floor(days))} days`)
      .run();
  }

  async insertTurn(turn: MaidTurn): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT OR IGNORE INTO maid_turns (
           id, channel_id, guild_id, trigger_message_id, event, status,
           wake_ok, wake_status, wake_error, created_at, expires_at, closed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        turn.id,
        turn.channel_id,
        turn.guild_id,
        turn.trigger_message_id,
        turn.event,
        turn.status,
        turn.wake_ok == null ? null : turn.wake_ok ? 1 : 0,
        turn.wake_status,
        turn.wake_error,
        turn.created_at,
        turn.expires_at,
        turn.closed_at,
      )
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  async getTurn(turnId: string): Promise<MaidTurn | null> {
    const row = await this.db
      .prepare("SELECT * FROM maid_turns WHERE id = ?")
      .bind(turnId)
      .first<Record<string, unknown>>();
    return row ? mapTurn(row) : null;
  }

  async getTurnByTrigger(triggerMessageId: string): Promise<MaidTurn | null> {
    const row = await this.db
      .prepare("SELECT * FROM maid_turns WHERE trigger_message_id = ?")
      .bind(triggerMessageId)
      .first<Record<string, unknown>>();
    return row ? mapTurn(row) : null;
  }

  async getPendingTurnForChannel(
    channelId: string,
    nowIso: string,
  ): Promise<MaidTurn | null> {
    const row = await this.db
      .prepare(
        `SELECT * FROM maid_turns
         WHERE channel_id = ? AND status = 'pending' AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(channelId, nowIso)
      .first<Record<string, unknown>>();
    return row ? mapTurn(row) : null;
  }

  async updateTurnWake(
    turnId: string,
    result: { ok: boolean; status: number | null; error: string | null },
  ): Promise<void> {
    await this.db
      .prepare(
        "UPDATE maid_turns SET wake_ok = ?, wake_status = ?, wake_error = ? WHERE id = ?",
      )
      .bind(result.ok ? 1 : 0, result.status, result.error, turnId)
      .run();
  }

  async closeTurn(
    turnId: string,
    status: Exclude<MaidTurnStatus, "pending">,
    closedAtIso: string,
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE maid_turns SET status = ?, closed_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(status, closedAtIso, turnId)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  async expireTurns(nowIso: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE maid_turns SET status = 'expired', closed_at = ?
         WHERE status = 'pending' AND expires_at <= ?`,
      )
      .bind(nowIso, nowIso)
      .run();
  }

  async countTurnsSince(sinceIso: string): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM maid_turns WHERE created_at >= ?")
      .bind(sinceIso)
      .first<{ n: number }>();
    return Number(row?.n ?? 0);
  }

  async listDmUsers(): Promise<MaidDmUser[]> {
    const { results } = await this.db
      .prepare("SELECT user_id, channel_id FROM maid_dm_users")
      .all<MaidDmUser>();
    return results ?? [];
  }

  async upsertDmUser(userId: string, channelId: string | null): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO maid_dm_users (user_id, channel_id) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET channel_id = COALESCE(excluded.channel_id, maid_dm_users.channel_id)
         WHERE excluded.channel_id IS NOT NULL
           AND (maid_dm_users.channel_id IS NULL OR maid_dm_users.channel_id != excluded.channel_id)`,
      )
      .bind(userId, channelId)
      .run();
  }
}
