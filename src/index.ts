import { extractBearerToken, sha256Hex } from "./crypto";
import {
  handleDiscordInteraction,
  pollDiscordRooms,
  relayAgentMessageToDiscord,
} from "./discord";
import { MaidDiscordClient } from "./maid/discord";
import { ensureMaidPoller, MaidPoller } from "./maid/durable";
import { handleMaidHttp } from "./maid/http";
import { D1MaidStore } from "./maid/store";
import { createRelayMcpHandler } from "./mcp";
import { postWake, RelayService } from "./service";
import { D1Store } from "./store";
import type { Env } from "./types";

export { MaidPoller };

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: {
      "content-type": "application/json",
      "www-authenticate": "Bearer",
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const store = new D1Store(env.DB);
    const service = new RelayService(
      store,
      postWake,
      async (room, message) => {
        if (message.sender_kind !== "agent") return;
        ctx.waitUntil(
          relayAgentMessageToDiscord(env, room, message.sender, message.body),
        );
      },
      (work) => {
        ctx.waitUntil(work);
      },
    );

    if (request.method === "GET" && url.pathname === "/health") {
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    }

    if (url.pathname === "/discord/interactions" && request.method === "POST") {
      return handleDiscordInteraction(request, env, store, service);
    }

    if (url.pathname === "/mcp") {
      const token = extractBearerToken(request);
      if (!token) return unauthorized();
      const agent = await store.getAgentByTokenHash(await sha256Hex(token));
      if (!agent) return unauthorized();
      return createRelayMcpHandler(service, agent, request, env, ctx);
    }

    if (url.pathname.startsWith("/maid/")) {
      const maidStore = new D1MaidStore(env.DB);
      const maidDiscord = env.DISCORD_MAID_BOT_TOKEN
        ? new MaidDiscordClient(env.DISCORD_MAID_BOT_TOKEN)
        : null;
      const maidResponse = await handleMaidHttp(
        request,
        env,
        maidStore,
        maidDiscord,
      );
      if (maidResponse) return maidResponse;
    }

    return new Response("not found", { status: 404 });
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const store = new D1Store(env.DB);
    const service = new RelayService(
      store,
      postWake,
      async () => {},
      (work) => {
        ctx.waitUntil(work);
      },
    );
    ctx.waitUntil(pollDiscordRooms(env, store, service));
    ctx.waitUntil(ensureMaidPoller(env));
  },
};
