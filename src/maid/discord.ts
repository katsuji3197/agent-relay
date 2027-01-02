import {
  DiscordRateLimitError,
  DiscordRateLimiter,
} from "./rate-limit";
import type {
  MaidDiscordChannel,
  MaidDiscordMessage,
  MaidDiscordUser,
} from "./types";

const DISCORD_API = "https://discord.com/api/v10";

// Workers' fetch throws Illegal invocation when called as a method (`this.fetchImpl`).
export const unboundFetch: typeof fetch = (...args) => fetch(...args);

export type MaidDiscordApi = {
  getSelf(): Promise<MaidDiscordUser>;
  listGuilds(): Promise<Array<{ id: string; name: string }>>;
  listGuildChannels(guildId: string): Promise<MaidDiscordChannel[]>;
  listActiveThreads(guildId: string): Promise<MaidDiscordChannel[]>;
  openDm(userId: string): Promise<MaidDiscordChannel>;
  getChannel(channelId: string): Promise<MaidDiscordChannel>;
  listMessagesAfter(
    channelId: string,
    afterId: string,
    limit?: number,
  ): Promise<MaidDiscordMessage[]>;
  listRecentMessages(
    channelId: string,
    limit?: number,
  ): Promise<MaidDiscordMessage[]>;
  sendTyping(channelId: string): Promise<void>;
  postMessage(
    channelId: string,
    payload: {
      content: string;
      replyToMessageId?: string | null;
      repliedUserId?: string | null;
    },
  ): Promise<{ id: string }>;
  blockedUntilMs(): number;
};

export class MaidDiscordClient implements MaidDiscordApi {
  constructor(
    private readonly token: string,
    private readonly limiter = new DiscordRateLimiter(),
    private readonly fetchImpl: typeof fetch = unboundFetch,
  ) {}

  blockedUntilMs(): number {
    return this.limiter.blockedUntilMs();
  }

  getSelf(): Promise<MaidDiscordUser> {
    return this.json("GET", "/users/@me");
  }

  listGuilds(): Promise<Array<{ id: string; name: string }>> {
    return this.json("GET", "/users/@me/guilds");
  }

  listGuildChannels(guildId: string): Promise<MaidDiscordChannel[]> {
    return this.json("GET", `/guilds/${guildId}/channels`);
  }

  async listActiveThreads(guildId: string): Promise<MaidDiscordChannel[]> {
    const body = await this.json<{ threads?: MaidDiscordChannel[] }>(
      "GET",
      `/guilds/${guildId}/threads/active`,
    );
    return body.threads ?? [];
  }

  openDm(userId: string): Promise<MaidDiscordChannel> {
    return this.json("POST", "/users/@me/channels", { recipient_id: userId });
  }

  getChannel(channelId: string): Promise<MaidDiscordChannel> {
    return this.json("GET", `/channels/${channelId}`);
  }

  listMessagesAfter(
    channelId: string,
    afterId: string,
    limit = 50,
  ): Promise<MaidDiscordMessage[]> {
    return this.json(
      "GET",
      `/channels/${channelId}/messages?after=${afterId}&limit=${limit}`,
    );
  }

  listRecentMessages(
    channelId: string,
    limit = 50,
  ): Promise<MaidDiscordMessage[]> {
    return this.json("GET", `/channels/${channelId}/messages?limit=${limit}`);
  }

  async sendTyping(channelId: string): Promise<void> {
    await this.request("POST", `/channels/${channelId}/typing`);
  }

  async postMessage(
    channelId: string,
    payload: {
      content: string;
      replyToMessageId?: string | null;
      repliedUserId?: string | null;
    },
  ): Promise<{ id: string }> {
    const body: Record<string, unknown> = {
      content: payload.content,
      allowed_mentions: {
        parse: [],
        users: payload.repliedUserId ? [payload.repliedUserId] : [],
        replied_user: Boolean(payload.repliedUserId),
      },
    };
    if (payload.replyToMessageId) {
      body.message_reference = {
        message_id: payload.replyToMessageId,
        fail_if_not_exists: false,
      };
    }
    return this.json("POST", `/channels/${channelId}/messages`, body);
  }

  private bucketKey(method: string, path: string): string {
    const parts = path.split("?")[0]?.split("/") ?? [];
    const normalized = parts.map((part, index) => {
      if (index > 0 && /^\d+$/.test(part)) return ":id";
      return part;
    });
    return `${method}:${normalized.join("/")}`;
  }

  private async json<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const response = await this.request(method, path, body);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    attempt = 0,
  ): Promise<Response> {
    const bucket = this.bucketKey(method, path);
    await this.limiter.beforeRequest(bucket);

    const headers: Record<string, string> = {
      authorization: `Bot ${this.token}`,
    };
    if (body !== undefined) headers["content-type"] = "application/json";

    const response = await this.fetchImpl(`${DISCORD_API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    let parsed: unknown = null;
    if (response.status === 429) {
      const text = await response.text();
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { message: text };
      }
    }

    this.limiter.observe(bucket, response.status, response.headers, parsed);

    if (response.status === 429) {
      if (attempt >= 1) {
        const retry =
          this.limiter.blockedUntilMs() > Date.now()
            ? this.limiter.blockedUntilMs() - Date.now()
            : 1000;
        throw new DiscordRateLimitError(Math.max(retry, 1), true);
      }
      await this.limiter.beforeRequest(bucket);
      return this.request(method, path, body, attempt + 1);
    }

    if (!response.ok) {
      throw new Error(`discord ${method} ${path} failed: ${response.status}`);
    }
    return response;
  }
}
