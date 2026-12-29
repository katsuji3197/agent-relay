import { DEFAULT_LOOP_GUARD_LIMIT, nextConsecutiveCount } from "../src/policy";
import type { Store } from "../src/store";
import type { Agent, Message, Room, SenderKind } from "../src/types";

export class MemoryStore implements Store {
  rooms: Room[] = [];
  agents: Agent[] = [];
  messages: Message[] = [];
  cursors = new Map<string, number>();

  private cursorKey(agentId: string, roomId: string): string {
    return `${agentId}:${roomId}`;
  }
  private seq = 0;
  now: () => number = () => Date.now();
  nextCreatedAt: string | null = null;

  addRoom(partial: Partial<Room> & { name: string }): Room {
    const room: Room = {
      id: partial.id ?? partial.name,
      name: partial.name,
      rules: partial.rules ?? "",
      summary: partial.summary ?? "",
      discord_channel_id: partial.discord_channel_id ?? null,
      loop_guard_limit: partial.loop_guard_limit ?? DEFAULT_LOOP_GUARD_LIMIT,
      consecutive_agent_messages: partial.consecutive_agent_messages ?? 0,
      discord_last_message_id: partial.discord_last_message_id ?? null,
    };
    this.rooms.push(room);
    return room;
  }

  addAgent(partial: Partial<Agent> & { name: string }): Agent {
    const agent: Agent = {
      id: partial.id ?? partial.name,
      name: partial.name,
      token_hash: partial.token_hash ?? `hash-${partial.name}`,
      wake_url: partial.wake_url ?? null,
      wake_secret: partial.wake_secret ?? null,
    };
    this.agents.push(agent);
    return agent;
  }

  async listRooms(): Promise<Room[]> {
    return [...this.rooms];
  }

  async getRoomByName(name: string): Promise<Room | null> {
    return this.rooms.find((room) => room.name === name) ?? null;
  }

  async getRoomByChannelId(channelId: string): Promise<Room | null> {
    return (
      this.rooms.find((room) => room.discord_channel_id === channelId) ?? null
    );
  }

  async listAgents(): Promise<Agent[]> {
    return [...this.agents];
  }

  async getAgentByName(name: string): Promise<Agent | null> {
    return this.agents.find((agent) => agent.name === name) ?? null;
  }

  async getAgentByTokenHash(tokenHash: string): Promise<Agent | null> {
    return this.agents.find((agent) => agent.token_hash === tokenHash) ?? null;
  }

  async getCursor(agentId: string, roomId: string): Promise<number> {
    return this.cursors.get(this.cursorKey(agentId, roomId)) ?? 0;
  }

  async setCursor(
    agentId: string,
    roomId: string,
    lastSeq: number,
  ): Promise<void> {
    const key = this.cursorKey(agentId, roomId);
    const current = this.cursors.get(key) ?? 0;
    this.cursors.set(key, Math.max(current, lastSeq));
  }

  async setWakeLink(
    agentId: string,
    wakeUrl: string | null,
    wakeSecret: string | null,
  ): Promise<void> {
    const agent = this.agents.find((item) => item.id === agentId);
    if (!agent) return;
    agent.wake_url = wakeUrl;
    agent.wake_secret = wakeSecret;
  }

  async findByIdempotency(
    sender: string,
    idempotencyKey: string,
  ): Promise<Message | null> {
    return (
      this.messages.find(
        (message) =>
          message.sender === sender && message.idempotency_key === idempotencyKey,
      ) ?? null
    );
  }

  async findByDiscordMessageId(
    discordMessageId: string,
  ): Promise<Message | null> {
    return (
      this.messages.find(
        (message) => message.discord_message_id === discordMessageId,
      ) ?? null
    );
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
    this.seq += 1;
    const createdAt =
      this.nextCreatedAt ?? new Date(this.now()).toISOString();
    this.nextCreatedAt = null;
    const message: Message = {
      seq: this.seq,
      room_id: input.room.id,
      sender: input.sender,
      sender_kind: input.senderKind,
      body: input.body,
      mentions: input.mentions,
      idempotency_key: input.idempotencyKey,
      discord_message_id: input.discordMessageId,
      created_at: createdAt,
    };
    this.messages.push(message);
    const room = this.rooms.find((item) => item.id === input.room.id);
    if (room) {
      room.consecutive_agent_messages = nextConsecutiveCount(
        input.senderKind,
        input.room.consecutive_agent_messages,
      );
    }
    return message;
  }

  async getMessagesSince(
    since: number,
    roomId: string | null,
    limit: number,
  ): Promise<Message[]> {
    return this.messages
      .filter((message) => message.seq > since)
      .filter((message) => (roomId ? message.room_id === roomId : true))
      .slice(0, limit);
  }

  async countMessagesSince(
    since: number,
    roomId: string | null,
  ): Promise<number> {
    return (await this.getMessagesSince(since, roomId, 10_000)).length;
  }

  async getLastMessageCreatedAt(roomId: string): Promise<string | null> {
    const rows = this.messages.filter((message) => message.room_id === roomId);
    return rows.at(-1)?.created_at ?? null;
  }

  async latestSeq(roomId: string | null): Promise<number> {
    const rows = roomId
      ? this.messages.filter((message) => message.room_id === roomId)
      : this.messages;
    return rows.at(-1)?.seq ?? 0;
  }

  async setDiscordLastMessageId(
    roomId: string,
    messageId: string,
  ): Promise<void> {
    const room = this.rooms.find((item) => item.id === roomId);
    if (room) room.discord_last_message_id = messageId;
  }
}
