import {
  canAgentPost,
  effectiveConsecutiveCount,
  frameMessageForAgent,
  isHttpsUrl,
  parseMentions,
  selectWakeTargets,
  WAKE_TIMEOUT_MS,
} from "./policy";
import type { Store } from "./store";
import type { Agent, Message, PostInput, PostResult, Room } from "./types";

export type WakeFn = (
  agent: Agent,
  payload: { room: string; seq: number; from: string },
) => Promise<void>;

export type AfterPostFn = (room: Room, message: Message) => Promise<void>;
export type ScheduleFn = (work: Promise<unknown>) => void | Promise<void>;

export type DeliveredMessage = Message & { framed: string; room: string };

export class RelayService {
  constructor(
    private readonly store: Store,
    private readonly wake: WakeFn = async () => {},
    private readonly afterPost: AfterPostFn = async () => {},
    private readonly schedule: ScheduleFn = async (work) => {
      await work;
    },
    private readonly now: () => number = () => Date.now(),
  ) {}

  async listRooms(): Promise<Room[]> {
    const rooms = await this.store.listRooms();
    return Promise.all(rooms.map((room) => this.withEffectiveCount(room)));
  }

  async checkMessages(
    agent: Agent,
    since: number | undefined,
    roomName?: string,
  ): Promise<{ new: false } | { new: true; unread: number; latest_seq: number }> {
    const rooms = await this.roomsForRead(roomName);
    if (rooms.length === 0) return { new: false };

    let unread = 0;
    let latest_seq = 0;
    for (const room of rooms) {
      const cursor = await this.cursorFor(agent, room.id, since);
      unread += await this.store.countMessagesSince(cursor, room.id);
      latest_seq = Math.max(latest_seq, await this.store.latestSeq(room.id));
    }
    if (unread === 0) return { new: false };
    return { new: true, unread, latest_seq };
  }

  async getMessages(
    agent: Agent,
    since: number | undefined,
    roomName: string | undefined,
    limit = 50,
  ): Promise<{ messages: DeliveredMessage[]; last_seq: number }> {
    const rooms = await this.roomsForRead(roomName);
    const pageSize = Math.min(Math.max(limit, 1), 100);
    if (rooms.length === 0) {
      return { messages: [], last_seq: since ?? 0 };
    }

    const roomById = new Map(rooms.map((room) => [room.id, room]));
    const collected: Message[] = [];
    for (const room of rooms) {
      const cursor = await this.cursorFor(agent, room.id, since);
      collected.push(
        ...(await this.store.getMessagesSince(cursor, room.id, pageSize)),
      );
    }
    collected.sort((a, b) => a.seq - b.seq);
    const rows = collected.slice(0, pageSize);

    if (since === undefined) {
      const lastByRoom = new Map<string, number>();
      for (const message of rows) {
        lastByRoom.set(message.room_id, message.seq);
      }
      for (const [roomId, lastSeq] of lastByRoom) {
        await this.store.setCursor(agent.id, roomId, lastSeq);
      }
    }

    const last = rows.at(-1)?.seq ?? since ?? 0;
    return {
      last_seq: last,
      messages: rows.map((message) => ({
        ...message,
        room: roomById.get(message.room_id)?.name ?? message.room_id,
        framed: frameMessageForAgent(message, agent.name),
      })),
    };
  }

  async postMessage(input: PostInput): Promise<PostResult> {
    const body = input.body.trim();
    if (!body) return { ok: false, error: "empty_body" };

    const room = await this.store.getRoomByName(input.roomName);
    if (!room) return { ok: false, error: "room_not_found" };

    if (input.idempotencyKey) {
      const existing = await this.store.findByIdempotency(
        input.sender,
        input.idempotencyKey,
      );
      if (existing) return { ok: true, message: existing, duplicate: true };
    }

    if (input.discordMessageId) {
      const existing = await this.store.findByDiscordMessageId(
        input.discordMessageId,
      );
      if (existing) return { ok: true, message: existing, duplicate: true };
    }

    const effectiveRoom = await this.withEffectiveCount(room);
    if (
      input.senderKind === "agent" &&
      !canAgentPost(
        effectiveRoom.consecutive_agent_messages,
        effectiveRoom.loop_guard_limit,
      )
    ) {
      return { ok: false, error: "loop_guard" };
    }

    const agents = await this.store.listAgents();
    const mentions = parseMentions(
      body,
      input.mentions ?? [],
      agents.map((agent) => agent.name),
    );

    const message = await this.store.insertMessage({
      room: effectiveRoom,
      sender: input.sender,
      senderKind: input.senderKind,
      body,
      mentions,
      idempotencyKey: input.idempotencyKey ?? null,
      discordMessageId: input.discordMessageId ?? null,
    });

    const targets = selectWakeTargets(agents, mentions, input.sender);
    if (targets.length > 0) {
      await this.schedule(
        Promise.all(
          targets.map((target) =>
            this.wake(target, {
              room: room.name,
              seq: message.seq,
              from: input.sender,
            }),
          ),
        ),
      );
    }

    await this.afterPost(room, message);

    return { ok: true, message, duplicate: false };
  }

  async setWakeLink(
    agent: Agent,
    wakeUrl: string | null,
    wakeSecret: string | null,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (wakeUrl !== null && !isHttpsUrl(wakeUrl)) {
      return { ok: false, error: "wake_url must be https" };
    }
    await this.store.setWakeLink(agent.id, wakeUrl, wakeSecret);
    return { ok: true };
  }

  private async withEffectiveCount(room: Room): Promise<Room> {
    const lastMessageAt = await this.store.getLastMessageCreatedAt(room.id);
    return {
      ...room,
      consecutive_agent_messages: effectiveConsecutiveCount(
        room.consecutive_agent_messages,
        lastMessageAt,
        this.now(),
      ),
    };
  }

  private async roomsForRead(roomName?: string): Promise<Room[]> {
    if (!roomName) return this.store.listRooms();
    const room = await this.store.getRoomByName(roomName);
    return room ? [room] : [];
  }

  private async cursorFor(
    agent: Agent,
    roomId: string,
    since: number | undefined,
  ): Promise<number> {
    if (typeof since === "number" && Number.isFinite(since)) return since;
    return this.store.getCursor(agent.id, roomId);
  }
}

export async function postWake(
  agent: Agent,
  payload: { room: string; seq: number; from: string },
): Promise<void> {
  if (!agent.wake_url || !isHttpsUrl(agent.wake_url)) return;
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (agent.wake_secret) {
    headers.authorization = `Bearer ${agent.wake_secret}`;
  }
  try {
    await fetch(agent.wake_url, {
      method: "POST",
      headers,
      body: JSON.stringify({ event: "mention", ...payload }),
      signal: AbortSignal.timeout(WAKE_TIMEOUT_MS),
    });
  } catch {
    // Wake is best-effort; posting already succeeded.
  }
}
