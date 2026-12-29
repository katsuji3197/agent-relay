import type { Agent, Message, Room, SenderKind } from "./types";

export type Store = {
  listRooms(): Promise<Room[]>;
  getRoomByName(name: string): Promise<Room | null>;
  getRoomByChannelId(channelId: string): Promise<Room | null>;
  listAgents(): Promise<Agent[]>;
  getAgentByName(name: string): Promise<Agent | null>;
  getAgentByTokenHash(tokenHash: string): Promise<Agent | null>;
  getCursor(agentId: string, roomId: string): Promise<number>;
  setCursor(agentId: string, roomId: string, lastSeq: number): Promise<void>;
  setWakeLink(
    agentId: string,
    wakeUrl: string | null,
    wakeSecret: string | null,
  ): Promise<void>;
  findByIdempotency(
    sender: string,
    idempotencyKey: string,
  ): Promise<Message | null>;
  findByDiscordMessageId(discordMessageId: string): Promise<Message | null>;
  insertMessage(input: {
    room: Room;
    sender: string;
    senderKind: SenderKind;
    body: string;
    mentions: string[];
    idempotencyKey: string | null;
    discordMessageId: string | null;
  }): Promise<Message>;
  getMessagesSince(
    since: number,
    roomId: string | null,
    limit: number,
  ): Promise<Message[]>;
  countMessagesSince(since: number, roomId: string | null): Promise<number>;
  latestSeq(roomId: string | null): Promise<number>;
  getLastMessageCreatedAt(roomId: string): Promise<string | null>;
  setDiscordLastMessageId(roomId: string, messageId: string): Promise<void>;
};

function parseMentionsJson(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function mapRoom(row: Record<string, unknown>): Room {
  return {
    id: String(row.id),
    name: String(row.name),
    rules: String(row.rules ?? ""),
    summary: String(row.summary ?? ""),
    discord_channel_id: row.discord_channel_id
      ? String(row.discord_channel_id)
      : null,
    loop_guard_limit: Number(row.loop_guard_limit),
    consecutive_agent_messages: Number(row.consecutive_agent_messages),
    discord_last_message_id: row.discord_last_message_id
      ? String(row.discord_last_message_id)
      : null,
  };
}

function mapAgent(row: Record<string, unknown>): Agent {
  return {
    id: String(row.id),
    name: String(row.name),
    token_hash: String(row.token_hash),
    wake_url: row.wake_url ? String(row.wake_url) : null,
    wake_secret: row.wake_secret ? String(row.wake_secret) : null,
  };
}

function mapMessage(row: Record<string, unknown>): Message {
  return {
    seq: Number(row.seq),
    room_id: String(row.room_id),
    sender: String(row.sender),
    sender_kind: row.sender_kind === "human" ? "human" : "agent",
    body: String(row.body),
    mentions: parseMentionsJson(String(row.mentions ?? "[]")),
    idempotency_key: row.idempotency_key ? String(row.idempotency_key) : null,
    discord_message_id: row.discord_message_id
      ? String(row.discord_message_id)
      : null,
    created_at: String(row.created_at ?? ""),
  };
}

export class D1Store implements Store {
  constructor(private readonly db: D1Database) {}

  async listRooms(): Promise<Room[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM rooms ORDER BY name")
      .all<Record<string, unknown>>();
    return (results ?? []).map(mapRoom);
  }

  async getRoomByName(name: string): Promise<Room | null> {
    const row = await this.db
      .prepare("SELECT * FROM rooms WHERE name = ?")
      .bind(name)
      .first<Record<string, unknown>>();
    return row ? mapRoom(row) : null;
  }

  async getRoomByChannelId(channelId: string): Promise<Room | null> {
    const row = await this.db
      .prepare("SELECT * FROM rooms WHERE discord_channel_id = ?")
      .bind(channelId)
      .first<Record<string, unknown>>();
    return row ? mapRoom(row) : null;
  }

  async listAgents(): Promise<Agent[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM agents ORDER BY name")
      .all<Record<string, unknown>>();
    return (results ?? []).map(mapAgent);
  }

  async getAgentByName(name: string): Promise<Agent | null> {
    const row = await this.db
      .prepare("SELECT * FROM agents WHERE name = ?")
      .bind(name)
      .first<Record<string, unknown>>();
    return row ? mapAgent(row) : null;
  }

  async getAgentByTokenHash(tokenHash: string): Promise<Agent | null> {
    const row = await this.db
      .prepare("SELECT * FROM agents WHERE token_hash = ?")
      .bind(tokenHash)
      .first<Record<string, unknown>>();
    return row ? mapAgent(row) : null;
  }

  async getCursor(agentId: string, roomId: string): Promise<number> {
    const row = await this.db
      .prepare(
        "SELECT last_seq FROM cursors WHERE agent_id = ? AND room_id = ?",
      )
      .bind(agentId, roomId)
      .first<{ last_seq: number }>();
    return row?.last_seq ?? 0;
  }

  async setCursor(
    agentId: string,
    roomId: string,
    lastSeq: number,
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO cursors (agent_id, room_id, last_seq) VALUES (?, ?, ?)
         ON CONFLICT(agent_id, room_id) DO UPDATE SET last_seq = MAX(cursors.last_seq, excluded.last_seq)`,
      )
      .bind(agentId, roomId, lastSeq)
      .run();
  }

  async setWakeLink(
    agentId: string,
    wakeUrl: string | null,
    wakeSecret: string | null,
  ): Promise<void> {
    await this.db
      .prepare("UPDATE agents SET wake_url = ?, wake_secret = ? WHERE id = ?")
      .bind(wakeUrl, wakeSecret, agentId)
      .run();
  }

  async findByIdempotency(
    sender: string,
    idempotencyKey: string,
  ): Promise<Message | null> {
    const row = await this.db
      .prepare(
        "SELECT * FROM messages WHERE sender = ? AND idempotency_key = ?",
      )
      .bind(sender, idempotencyKey)
      .first<Record<string, unknown>>();
    return row ? mapMessage(row) : null;
  }

  async findByDiscordMessageId(
    discordMessageId: string,
  ): Promise<Message | null> {
    const row = await this.db
      .prepare("SELECT * FROM messages WHERE discord_message_id = ?")
      .bind(discordMessageId)
      .first<Record<string, unknown>>();
    return row ? mapMessage(row) : null;
  }

  async insertMessage(input: {
    room: Room;
    sender: string;
    senderKind: SenderKind;
    body: string;
    mentions: string[];
    idempotencyKey: string | null;
    discordMessageId: string | null;
  }): Promise<Message> {
    const nextCount =
      input.senderKind === "human"
        ? 0
        : input.room.consecutive_agent_messages + 1;

    const insert = this.db
      .prepare(
        `INSERT INTO messages
          (room_id, sender, sender_kind, body, mentions, idempotency_key, discord_message_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         RETURNING *`,
      )
      .bind(
        input.room.id,
        input.sender,
        input.senderKind,
        input.body,
        JSON.stringify(input.mentions),
        input.idempotencyKey,
        input.discordMessageId,
      );

    const update = this.db
      .prepare(
        "UPDATE rooms SET consecutive_agent_messages = ? WHERE id = ?",
      )
      .bind(nextCount, input.room.id);

    const [inserted] = await this.db.batch([insert, update]);
    const row = inserted?.results?.[0] as Record<string, unknown> | undefined;
    if (!row) throw new Error("failed to read inserted message");
    return mapMessage(row);
  }

  async getMessagesSince(
    since: number,
    roomId: string | null,
    limit: number,
  ): Promise<Message[]> {
    const stmt = roomId
      ? this.db
          .prepare(
            "SELECT * FROM messages WHERE seq > ? AND room_id = ? ORDER BY seq ASC LIMIT ?",
          )
          .bind(since, roomId, limit)
      : this.db
          .prepare(
            "SELECT * FROM messages WHERE seq > ? ORDER BY seq ASC LIMIT ?",
          )
          .bind(since, limit);
    const { results } = await stmt.all<Record<string, unknown>>();
    return (results ?? []).map(mapMessage);
  }

  async countMessagesSince(
    since: number,
    roomId: string | null,
  ): Promise<number> {
    const row = roomId
      ? await this.db
          .prepare(
            "SELECT COUNT(*) AS n FROM messages WHERE seq > ? AND room_id = ?",
          )
          .bind(since, roomId)
          .first<{ n: number }>()
      : await this.db
          .prepare("SELECT COUNT(*) AS n FROM messages WHERE seq > ?")
          .bind(since)
          .first<{ n: number }>();
    return Number(row?.n ?? 0);
  }

  async getLastMessageCreatedAt(roomId: string): Promise<string | null> {
    const row = await this.db
      .prepare(
        "SELECT created_at FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .bind(roomId)
      .first<{ created_at: string }>();
    return row?.created_at ?? null;
  }

  async latestSeq(roomId: string | null): Promise<number> {
    const row = roomId
      ? await this.db
          .prepare("SELECT MAX(seq) AS seq FROM messages WHERE room_id = ?")
          .bind(roomId)
          .first<{ seq: number | null }>()
      : await this.db
          .prepare("SELECT MAX(seq) AS seq FROM messages")
          .first<{ seq: number | null }>();
    return Number(row?.seq ?? 0);
  }

  async setDiscordLastMessageId(
    roomId: string,
    messageId: string,
  ): Promise<void> {
    await this.db
      .prepare("UPDATE rooms SET discord_last_message_id = ? WHERE id = ?")
      .bind(messageId, roomId)
      .run();
  }
}
