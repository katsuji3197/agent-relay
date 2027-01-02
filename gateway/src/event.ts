export type GatewayRelayEvent = {
  id: string;
  channel_id: string;
  guild_id: string | null;
  guild_name: string | null;
  channel_name: string;
  is_dm: boolean;
  is_thread: boolean;
  content: string;
  timestamp: string;
  author: {
    id: string;
    username?: string;
    global_name?: string | null;
    bot?: boolean;
  };
  mentions: Array<{ id: string }>;
  reply_to: string | null;
  reply_author_id: string | null;
};

type MessageLike = {
  id: string;
  channelId: string;
  guildId: string | null;
  content: string;
  createdAt: Date;
  author: {
    id: string;
    username?: string;
    globalName?: string | null;
    bot?: boolean;
  };
  mentions: { users: { keys(): IterableIterator<string> } };
  reference?: { messageId?: string | null } | null;
  guild?: { name?: string | null } | null;
  channel: {
    name?: string | null;
    isDMBased(): boolean;
    isThread(): boolean;
  };
};

export function toRelayEvent(
  message: MessageLike,
  replyAuthorId: string | null,
): GatewayRelayEvent {
  return {
    id: message.id,
    channel_id: message.channelId,
    guild_id: message.guildId,
    guild_name: message.guild?.name ?? null,
    channel_name: message.channel.name?.trim() || (message.channel.isDMBased() ? "DM" : message.channelId),
    is_dm: message.channel.isDMBased(),
    is_thread: message.channel.isThread(),
    content: message.content ?? "",
    timestamp: message.createdAt.toISOString(),
    author: {
      id: message.author.id,
      username: message.author.username,
      global_name: message.author.globalName ?? null,
      bot: Boolean(message.author.bot),
    },
    mentions: [...message.mentions.users.keys()].map((id) => ({ id })),
    reply_to: message.reference?.messageId ?? null,
    reply_author_id: replyAuthorId,
  };
}
