export type MaidTurnStatus = "pending" | "replied" | "skipped" | "expired";
export type MaidWakeEvent = "direct" | "ambient";
export type MaidChannelMode = "on" | "off";

export type MaidGuild = {
  id: string;
  name: string;
};

export type MaidChannel = {
  id: string;
  guild_id: string | null;
  name: string;
  is_dm: boolean;
  is_thread: boolean;
  last_message_id: string | null;
  mode: MaidChannelMode;
  cooldown_ms: number | null;
  last_wake_at: string | null;
  consecutive_maid_replies: number;
  last_human_at: string | null;
};

export type MaidTurn = {
  id: string;
  channel_id: string;
  guild_id: string | null;
  trigger_message_id: string;
  event: MaidWakeEvent;
  status: MaidTurnStatus;
  wake_ok: boolean | null;
  wake_status: number | null;
  wake_error: string | null;
  created_at: string;
  expires_at: string;
  closed_at: string | null;
};

export type MaidLoggedMessage = {
  id: string;
  channel_id: string;
  guild_id: string | null;
  author_id: string;
  author_name: string;
  is_bot: boolean;
  is_owner: boolean;
  content: string;
  reply_to: string | null;
  created_at: string;
};

export type MaidObservedMessage = MaidLoggedMessage & {
  mentioned_maid: boolean;
  reply_to_maid: boolean;
};

export type MaidDmUser = {
  user_id: string;
  channel_id: string | null;
};

export type MaidRuntimeConfig = {
  enabled: boolean;
  ambientCooldownMs: number;
  hourlyWakeCap: number;
  consecutiveReplyLimit: number;
  turnTtlMs: number;
};

export type MaidDiscordUser = {
  id: string;
  username?: string;
  global_name?: string | null;
  bot?: boolean;
};

export type MaidDiscordMessage = {
  id: string;
  content?: string;
  channel_id: string;
  timestamp?: string;
  author?: MaidDiscordUser;
  mentions?: MaidDiscordUser[];
  referenced_message?: {
    id?: string;
    author?: MaidDiscordUser;
  } | null;
  message_reference?: {
    message_id?: string;
  } | null;
};

export type MaidDiscordChannel = {
  id: string;
  type: number;
  name?: string | null;
  guild_id?: string;
  last_message_id?: string | null;
  recipients?: MaidDiscordUser[];
};

export type MaidWakePayloadMessage = {
  id: string;
  author_id: string;
  author_name: string;
  is_owner: boolean;
  is_bot: boolean;
  content: string;
  reply_to: string | null;
  timestamp: string;
};

export type MaidWakePayload = {
  event: MaidWakeEvent;
  turn_id: string;
  guild: { id: string; name: string } | null;
  channel: {
    id: string;
    name: string;
    is_dm: boolean;
    is_thread: boolean;
  };
  trigger_message_id: string;
  messages: MaidWakePayloadMessage[];
  reply_endpoint: string;
};
