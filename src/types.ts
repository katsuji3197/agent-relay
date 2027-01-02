export type SenderKind = "human" | "agent";

export type Room = {
  id: string;
  name: string;
  rules: string;
  summary: string;
  discord_channel_id: string | null;
  loop_guard_limit: number;
  consecutive_agent_messages: number;
  discord_last_message_id: string | null;
};

export type Agent = {
  id: string;
  name: string;
  token_hash: string;
  wake_url: string | null;
  wake_secret: string | null;
};

export type Message = {
  seq: number;
  room_id: string;
  sender: string;
  sender_kind: SenderKind;
  body: string;
  mentions: string[];
  idempotency_key: string | null;
  discord_message_id: string | null;
  created_at: string;
};

export type PostInput = {
  roomName: string;
  sender: string;
  senderKind: SenderKind;
  body: string;
  mentions?: string[];
  idempotencyKey?: string | null;
  discordMessageId?: string | null;
};

export type PostResult =
  | { ok: true; message: Message; duplicate: boolean }
  | { ok: false; error: "room_not_found" | "loop_guard" | "empty_body" };

export type Env = {
  DB: D1Database;
  DISCORD_BOT_TOKEN: string;
  DISCORD_PUBLIC_KEY: string;
  DISCORD_APPLICATION_ID: string;
  HUMAN_DISCORD_USER_IDS: string;
  MAID_POLLER?: DurableObjectNamespace;
  DISCORD_MAID_BOT_TOKEN?: string;
  DISCORD_MAID_BOT_USER_ID?: string;
  MAID_WAKE_URL?: string;
  MAID_WAKE_SECRET?: string;
  MAID_API_KEY?: string;
  MAID_PUBLIC_BASE_URL?: string;
  MAID_DM_USER_IDS?: string;
  MAID_AMBIENT_COOLDOWN_MS?: string;
  MAID_HOURLY_WAKE_CAP?: string;
  MAID_CONSECUTIVE_REPLY_LIMIT?: string;
  MAID_TURN_TTL_MS?: string;
  MAID_GATEWAY_SECRET?: string;
};
