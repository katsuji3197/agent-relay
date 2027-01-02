import { spawnSync } from "node:child_process";
import {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  type Message,
} from "discord.js";
import { toRelayEvent } from "./event.js";

const HEARTBEAT_MS = 30_000;
const POST_TIMEOUT_MS = 8_000;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`missing required env ${name}`);
    process.exit(1);
  }
  return value;
}

function notifySystemd(message: string): void {
  if (!process.env.NOTIFY_SOCKET) return;
  spawnSync("systemd-notify", [message], { stdio: "ignore" });
}

async function postJson(
  baseUrl: string,
  path: string,
  secret: string,
  body: unknown,
): Promise<void> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`worker ${path} failed: ${response.status}`);
  }
}

async function resolveReplyAuthor(message: Message): Promise<string | null> {
  const replyId = message.reference?.messageId;
  if (!replyId) return null;
  try {
    const referenced =
      message.channel.isTextBased()
        ? await message.channel.messages.fetch(replyId)
        : null;
    return referenced?.author.id ?? null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const token = requiredEnv("DISCORD_MAID_BOT_TOKEN");
  const baseUrl = requiredEnv("RELAY_BASE_URL").replace(/\/+$/, "");
  const secret = requiredEnv("MAID_GATEWAY_SECRET");
  const activity = process.env.MAID_GATEWAY_ACTIVITY?.trim();

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel],
    presence: {
      status: "online",
      activities: activity
        ? [{ name: "Custom Status", type: ActivityType.Custom, state: activity }]
        : [],
    },
  });

  client.once(Events.ClientReady, (ready) => {
    console.log(`maid gateway ready as ${ready.user.tag}`);
  });

  client.on(Events.MessageCreate, (message) => {
    void (async () => {
      if (message.author.bot) return;
      if (message.partial) {
        try {
          await message.fetch();
        } catch (error) {
          console.error("failed to fetch partial message", error);
          return;
        }
      }
      if (message.channel.partial) {
        try {
          await message.channel.fetch();
        } catch (error) {
          console.error("failed to fetch partial channel", error);
          return;
        }
      }
      const replyAuthorId = await resolveReplyAuthor(message);
      const event = toRelayEvent(message, replyAuthorId);
      try {
        await postJson(baseUrl, "/maid/gateway/event", secret, event);
      } catch (error) {
        console.error("failed to forward gateway event", error);
      }
    })();
  });

  const heartbeat = setInterval(() => {
    void postJson(baseUrl, "/maid/gateway/heartbeat", secret, {
      at: Date.now(),
    }).catch((error) => {
      console.error("gateway heartbeat failed", error);
    });
    notifySystemd("WATCHDOG=1");
  }, HEARTBEAT_MS);

  const shutdown = () => {
    clearInterval(heartbeat);
    client.destroy();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await client.login(token);
  await postJson(baseUrl, "/maid/gateway/heartbeat", secret, { at: Date.now() });
  notifySystemd("READY=1");
  notifySystemd("WATCHDOG=1");
}

process.on("uncaughtException", (error) => {
  console.error("uncaughtException", error);
  process.exit(1);
});
process.on("unhandledRejection", (error) => {
  console.error("unhandledRejection", error);
  process.exit(1);
});

main().catch((error) => {
  console.error("gateway fatal", error);
  process.exit(1);
});
