import {
  canAgentPost,
  frameMessageForAgent,
  isHttpsUrl,
  parseMentions,
  selectWakeTargets,
} from "./policy";
import type { Store } from "./store";
import type { Agent, Message, PostInput, PostResult, Room } from "./types";

export type WakeFn = (
  agent: Agent,
  payload: { room: string; seq: number; from: string },
) => Promise<void>;

export type AfterPostFn = (room: Room, message: Message) => Promise<void>;

export class RelayService {
  constructor(
    private readonly store: Store,
    private readonly wake: WakeFn = async () => {},
    private readonly afterPost: AfterPostFn = async () => {},
  ) {}

  listRooms(): Promise<Room[]> {
    return this.store.listRooms();
  }

  async resolveSince(
    agent: Agent,
    since: number | undefined,
  ): Promise<number> {
    if (typeof since === "number" && Number.isFinite(since)) return since;
    return this.store.getCursor(agent.id);
  }

  async checkMessages(
    agent: Agent,
    since: number | undefined,
    roomName?: string,
  ): Promise<{ new: false } | { new: true; unread: number; latest_seq: number }> {
    const roomId = await this.roomId(roomName);
    if (roomName && !roomId) {
      return { new: false };
    }
    const cursor = await this.resolveSince(agent, since);
    const unread = await this.store.countMessagesSince(cursor, roomId);
    if (unread === 0) return { new: false };
    const latest_seq = await this.store.latestSeq(roomId);
    return { new: true, unread, latest_seq };
  }

  async getMessages(
    agent: Agent,
    since: number | undefined,
    roomName: string | undefined,
    limit = 50,
  ): Promise<{ messages: Array<Message & { framed: string }>; last_seq: number }> {
    const roomId = await this.roomId(roomName);
    if (roomName && !roomId) {
      return { messages: [], last_seq: await this.resolveSince(agent, since) };
    }
    const cursor = await this.resolveSince(agent, since);
    const rows = await this.store.getMessagesSince(
      cursor,
      roomId,
      Math.min(Math.max(limit, 1), 100),
    );
    const last = rows.at(-1)?.seq ?? cursor;
    if (rows.length > 0) {
      await this.store.setCursor(agent.id, last);
    }
    return {
      last_seq: last,
      messages: rows.map((message) => ({
        ...message,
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

    if (
      input.senderKind === "agent" &&
      !canAgentPost(room.consecutive_agent_messages, room.loop_guard_limit)
    ) {
      return { ok: false, error: "loop_guard" };
    }

    const agents = await this.store.listAgents();
    const known = new Set(agents.map((a) => a.name.toLowerCase()));
    const mentions = parseMentions(body, input.mentions ?? []).filter((name) =>
      known.has(name.toLowerCase()),
    );

    const message = await this.store.insertMessage({
      room,
      sender: input.sender,
      senderKind: input.senderKind,
      body,
      mentions,
      idempotencyKey: input.idempotencyKey ?? null,
      discordMessageId: input.discordMessageId ?? null,
    });

    const targets = selectWakeTargets(agents, mentions, input.sender);
    await Promise.all(
      targets.map((target) =>
        this.wake(target, {
          room: room.name,
          seq: message.seq,
          from: input.sender,
        }),
      ),
    );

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

  private async roomId(roomName?: string): Promise<string | null> {
    if (!roomName) return null;
    const room = await this.store.getRoomByName(roomName);
    return room?.id ?? null;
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
    });
  } catch {
    // Wake is best-effort; posting already succeeded.
  }
}
