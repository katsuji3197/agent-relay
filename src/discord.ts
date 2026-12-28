import {
  isAllowedHuman,
  parseAllowlist,
  startingDiscordCursor,
} from "./policy";
import type { RelayService } from "./service";
import type { Store } from "./store";
import type { Env, Room } from "./types";
import { verifyDiscordSignature } from "./crypto";

const DISCORD_API = "https://discord.com/api/v10";

type DiscordUser = {
  id: string;
  username?: string;
  bot?: boolean;
};

type DiscordMessage = {
  id: string;
  content?: string;
  channel_id: string;
  author?: DiscordUser;
};

type Interaction = {
  type: number;
  data?: {
    name?: string;
    options?: Array<{ name: string; value?: string }>;
  };
  member?: { user?: DiscordUser };
  user?: DiscordUser;
  channel_id?: string;
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function interactionUser(interaction: Interaction): DiscordUser | null {
  return interaction.member?.user ?? interaction.user ?? null;
}

export async function handleDiscordInteraction(
  request: Request,
  env: Env,
  store: Store,
  service: RelayService,
): Promise<Response> {
  const rawBody = await request.text();
  const ok = await verifyDiscordSignature(
    env.DISCORD_PUBLIC_KEY,
    request.headers.get("X-Signature-Ed25519"),
    request.headers.get("X-Signature-Timestamp"),
    rawBody,
  );
  if (!ok) return new Response("invalid request signature", { status: 401 });

  let interaction: Interaction;
  try {
    interaction = JSON.parse(rawBody) as Interaction;
  } catch {
    return new Response("bad request", { status: 400 });
  }

  if (interaction.type === 1) return json({ type: 1 });

  if (interaction.type !== 2 || interaction.data?.name !== "post") {
    return json({
      type: 4,
      data: { content: "unsupported interaction", flags: 64 },
    });
  }

  const user = interactionUser(interaction);
  if (!user || user.bot) {
    return json({
      type: 4,
      data: { content: "human users only", flags: 64 },
    });
  }

  const allowlist = parseAllowlist(env.HUMAN_DISCORD_USER_IDS);
  if (!isAllowedHuman(user.id, allowlist)) {
    return json({
      type: 4,
      data: { content: "you are not allowed to post as the human", flags: 64 },
    });
  }

  const channelId = interaction.channel_id;
  if (!channelId) {
    return json({
      type: 4,
      data: { content: "missing channel", flags: 64 },
    });
  }

  const room = await store.getRoomByChannelId(channelId);
  if (!room) {
    return json({
      type: 4,
      data: { content: "this channel is not linked to a room", flags: 64 },
    });
  }

  const body =
    interaction.data?.options?.find((opt) => opt.name === "message")?.value ??
    "";
  const result = await service.postMessage({
    roomName: room.name,
    sender: "human",
    senderKind: "human",
    body,
  });

  if (!result.ok) {
    return json({
      type: 4,
      data: { content: `could not post: ${result.error}`, flags: 64 },
    });
  }

  return json({
    type: 4,
    data: {
      content: `**human**: ${result.message.body}`,
      allowed_mentions: { parse: [] },
    },
  });
}

async function discordGet<T>(
  env: Env,
  path: string,
): Promise<T> {
  const response = await fetch(`${DISCORD_API}${path}`, {
    headers: { authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
  });
  if (!response.ok) {
    throw new Error(`discord GET ${path} failed: ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function relayAgentMessageToDiscord(
  env: Env,
  room: Room,
  sender: string,
  body: string,
): Promise<void> {
  if (!room.discord_channel_id || !env.DISCORD_BOT_TOKEN) return;
  await fetch(`${DISCORD_API}/channels/${room.discord_channel_id}/messages`, {
    method: "POST",
    headers: {
      authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      content: `**${sender}**: ${body}`.slice(0, 2000),
      allowed_mentions: { parse: [] },
    }),
  });
}

export async function pollDiscordRooms(
  env: Env,
  store: Store,
  service: RelayService,
): Promise<void> {
  if (!env.DISCORD_BOT_TOKEN) return;
  const rooms = await store.listRooms();
  const allowlist = parseAllowlist(env.HUMAN_DISCORD_USER_IDS);

  for (const room of rooms) {
    if (!room.discord_channel_id) continue;
    try {
      await pollRoom(env, store, service, room, allowlist);
    } catch (error) {
      console.error("discord poll failed", room.name, error);
    }
  }
}

async function pollRoom(
  env: Env,
  store: Store,
  service: RelayService,
  room: Room,
  allowlist: Set<string>,
): Promise<void> {
  const channelId = room.discord_channel_id;
  if (!channelId) return;

  if (!room.discord_last_message_id) {
    const latest = await discordGet<DiscordMessage[]>(
      env,
      `/channels/${channelId}/messages?limit=1`,
    );
    await store.setDiscordLastMessageId(
      room.id,
      startingDiscordCursor(latest[0]?.id),
    );
    return;
  }

  const fetched = await discordGet<DiscordMessage[]>(
    env,
    `/channels/${channelId}/messages?after=${room.discord_last_message_id}&limit=50`,
  );
  const ordered = [...fetched].sort((a, b) =>
    BigInt(a.id) < BigInt(b.id) ? -1 : 1,
  );

  let lastId = room.discord_last_message_id;
  for (const message of ordered) {
    lastId = message.id;
    const author = message.author;
    if (!author || author.bot) continue;
    if (!isAllowedHuman(author.id, allowlist)) continue;
    const body = (message.content ?? "").trim();
    if (!body) continue;
    await service.postMessage({
      roomName: room.name,
      sender: "human",
      senderKind: "human",
      body,
      discordMessageId: message.id,
    });
  }

  if (lastId !== room.discord_last_message_id) {
    await store.setDiscordLastMessageId(room.id, lastId);
  }
}
