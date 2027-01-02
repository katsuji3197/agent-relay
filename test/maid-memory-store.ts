import type { MaidStore } from "../src/maid/store";
import type {
  MaidChannel,
  MaidChannelMode,
  MaidDmUser,
  MaidGuild,
  MaidLoggedMessage,
  MaidTurn,
  MaidTurnStatus,
} from "../src/maid/types";

export class MemoryMaidStore implements MaidStore {
  config = new Map<string, string>([
    ["enabled", "1"],
    ["ambient_cooldown_ms", "180000"],
    ["hourly_wake_cap", "30"],
    ["consecutive_reply_limit", "3"],
    ["turn_ttl_ms", "900000"],
  ]);
  guilds: MaidGuild[] = [];
  channels = new Map<string, MaidChannel>();
  messages = new Map<string, MaidLoggedMessage>();
  turns = new Map<string, MaidTurn>();
  dmUsers = new Map<string, MaidDmUser>();

  async getConfigMap(): Promise<Record<string, string>> {
    return Object.fromEntries(this.config);
  }

  async setConfig(key: string, value: string): Promise<void> {
    if (this.config.get(key) === value) return;
    this.config.set(key, value);
  }

  async listGuilds(): Promise<MaidGuild[]> {
    return [...this.guilds];
  }

  async upsertGuild(guild: MaidGuild): Promise<void> {
    const index = this.guilds.findIndex((item) => item.id === guild.id);
    if (index === -1) this.guilds.push(guild);
    else if (this.guilds[index]?.name !== guild.name) this.guilds[index] = guild;
  }

  async getChannel(channelId: string): Promise<MaidChannel | null> {
    const channel = this.channels.get(channelId);
    return channel ? { ...channel } : null;
  }

  async listChannels(): Promise<MaidChannel[]> {
    return [...this.channels.values()].map((channel) => ({ ...channel }));
  }

  async upsertChannel(channel: MaidChannel): Promise<void> {
    const existing = this.channels.get(channel.id);
    if (!existing) {
      this.channels.set(channel.id, { ...channel });
      return;
    }
    const next = {
      ...existing,
      guild_id: channel.guild_id,
      name: channel.name,
      is_dm: channel.is_dm,
      is_thread: channel.is_thread,
      last_message_id: existing.last_message_id ?? channel.last_message_id,
    };
    if (
      next.guild_id === existing.guild_id &&
      next.name === existing.name &&
      next.is_dm === existing.is_dm &&
      next.is_thread === existing.is_thread &&
      next.last_message_id === existing.last_message_id
    ) {
      return;
    }
    this.channels.set(channel.id, next);
  }

  async setChannelCursor(
    channelId: string,
    lastMessageId: string,
  ): Promise<void> {
    const channel = this.channels.get(channelId);
    if (channel) channel.last_message_id = lastMessageId;
  }

  async setChannelMode(
    channelId: string,
    mode: MaidChannelMode,
  ): Promise<void> {
    const channel = this.channels.get(channelId);
    if (channel) channel.mode = mode;
  }

  async markChannelWake(channelId: string, atIso: string): Promise<void> {
    const channel = this.channels.get(channelId);
    if (channel) channel.last_wake_at = atIso;
  }

  async resetConsecutiveReplies(channelId: string): Promise<void> {
    const channel = this.channels.get(channelId);
    if (channel && channel.consecutive_maid_replies !== 0) {
      channel.consecutive_maid_replies = 0;
      channel.last_human_at = new Date().toISOString();
    }
  }

  async incrementConsecutiveReplies(channelId: string): Promise<void> {
    const channel = this.channels.get(channelId);
    if (channel) channel.consecutive_maid_replies += 1;
  }

  async insertMessage(message: MaidLoggedMessage): Promise<boolean> {
    if (this.messages.has(message.id)) return false;
    this.messages.set(message.id, { ...message });
    return true;
  }

  async getMessage(messageId: string): Promise<MaidLoggedMessage | null> {
    const message = this.messages.get(messageId);
    return message ? { ...message } : null;
  }

  async listRecentMessages(
    channelId: string,
    limit: number,
  ): Promise<MaidLoggedMessage[]> {
    return [...this.messages.values()]
      .filter((message) => message.channel_id === channelId)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(-limit)
      .map((message) => ({ ...message }));
  }

  async pruneMessagesOlderThanDays(_days: number): Promise<void> {}

  async insertTurn(turn: MaidTurn): Promise<boolean> {
    for (const existing of this.turns.values()) {
      if (existing.trigger_message_id === turn.trigger_message_id) return false;
    }
    if (this.turns.has(turn.id)) return false;
    this.turns.set(turn.id, { ...turn });
    return true;
  }

  async getTurn(turnId: string): Promise<MaidTurn | null> {
    const turn = this.turns.get(turnId);
    return turn ? { ...turn } : null;
  }

  async getTurnByTrigger(triggerMessageId: string): Promise<MaidTurn | null> {
    for (const turn of this.turns.values()) {
      if (turn.trigger_message_id === triggerMessageId) return { ...turn };
    }
    return null;
  }

  async getPendingTurnForChannel(
    channelId: string,
    nowIso: string,
  ): Promise<MaidTurn | null> {
    const pending = [...this.turns.values()]
      .filter(
        (turn) =>
          turn.channel_id === channelId &&
          turn.status === "pending" &&
          turn.expires_at > nowIso,
      )
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return pending[0] ? { ...pending[0] } : null;
  }

  async updateTurnWake(
    turnId: string,
    result: { ok: boolean; status: number | null; error: string | null },
  ): Promise<void> {
    const turn = this.turns.get(turnId);
    if (!turn) return;
    turn.wake_ok = result.ok;
    turn.wake_status = result.status;
    turn.wake_error = result.error;
  }

  async closeTurn(
    turnId: string,
    status: Exclude<MaidTurnStatus, "pending">,
    closedAtIso: string,
  ): Promise<boolean> {
    const turn = this.turns.get(turnId);
    if (!turn || turn.status !== "pending") return false;
    turn.status = status;
    turn.closed_at = closedAtIso;
    return true;
  }

  async expireTurns(nowIso: string): Promise<void> {
    for (const turn of this.turns.values()) {
      if (turn.status === "pending" && turn.expires_at <= nowIso) {
        turn.status = "expired";
        turn.closed_at = nowIso;
      }
    }
  }

  async countTurnsSince(sinceIso: string): Promise<number> {
    return [...this.turns.values()].filter((turn) => turn.created_at >= sinceIso)
      .length;
  }

  async listDmUsers(): Promise<MaidDmUser[]> {
    return [...this.dmUsers.values()].map((row) => ({ ...row }));
  }

  async upsertDmUser(userId: string, channelId: string | null): Promise<void> {
    const existing = this.dmUsers.get(userId);
    const nextChannelId = channelId ?? existing?.channel_id ?? null;
    if (existing && existing.channel_id === nextChannelId) return;
    this.dmUsers.set(userId, {
      user_id: userId,
      channel_id: nextChannelId,
    });
  }
}
