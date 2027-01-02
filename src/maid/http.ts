import { extractBearerToken } from "../crypto";
import type { Env } from "../types";
import type { MaidDiscordApi } from "./discord";
import {
  consecutiveLimitReached,
  isoFromMs,
  maidAllowedMentions,
  mergeMaidConfig,
  splitDiscordContent,
} from "./policy";
import type { MaidStore } from "./store";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function unauthorized(): Response {
  return json({ error: "unauthorized" }, 401);
}

async function authorize(request: Request, env: Env): Promise<boolean> {
  const expected = env.MAID_API_KEY?.trim();
  if (!expected) return false;
  const token = extractBearerToken(request);
  if (!token) return false;
  return timingSafeEqualString(token, expected);
}

function timingSafeEqualString(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  const length = Math.max(a.byteLength, b.byteLength);
  let diff = a.byteLength === b.byteLength ? 0 : 1;
  for (let i = 0; i < length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value = (await request.json()) as unknown;
    if (!value || typeof value !== "object") return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function resolveOpenTurn(
  store: MaidStore,
  turnId: string | null,
  channelId: string | null,
  nowIso: string,
) {
  await store.expireTurns(nowIso);
  if (turnId) {
    const turn = await store.getTurn(turnId);
    if (!turn) return { error: "turn_not_found" as const };
    if (turn.status !== "pending") return { error: "turn_closed" as const };
    if (turn.expires_at <= nowIso) {
      await store.closeTurn(turn.id, "expired", nowIso);
      return { error: "turn_expired" as const };
    }
    if (channelId && channelId !== turn.channel_id) {
      return { error: "channel_mismatch" as const };
    }
    return { turn };
  }
  if (!channelId) return { error: "missing_turn" as const };
  const turn = await store.getPendingTurnForChannel(channelId, nowIso);
  if (!turn) return { error: "no_open_turn" as const };
  return { turn };
}

export async function handleMaidHttp(
  request: Request,
  env: Env,
  store: MaidStore,
  discord: MaidDiscordApi | null,
  now: () => number = () => Date.now(),
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/maid/")) return null;
  if (!(await authorize(request, env))) return unauthorized();

  if (url.pathname === "/maid/context" && request.method === "GET") {
    const channelId = url.searchParams.get("channel_id")?.trim();
    if (!channelId) return json({ error: "missing_channel_id" }, 400);
    const limitRaw = Number(url.searchParams.get("limit") ?? "30");
    const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? limitRaw : 30, 1), 50);

    if (discord) {
      try {
        const recent = await discord.listRecentMessages(channelId, limit);
        return json({
          channel_id: channelId,
          messages: recent
            .slice()
            .reverse()
            .map((message) => ({
              id: message.id,
              author_id: message.author?.id ?? "",
              author_name: message.author
                ? message.author.global_name || message.author.username || ""
                : "",
              is_bot: Boolean(message.author?.bot),
              content: message.content ?? "",
              reply_to:
                message.referenced_message?.id ??
                message.message_reference?.message_id ??
                null,
              timestamp: message.timestamp ?? "",
            })),
        });
      } catch (error) {
        console.error("maid context discord fetch failed", error);
      }
    }

    const logged = await store.listRecentMessages(channelId, limit);
    return json({ channel_id: channelId, messages: logged });
  }

  if (url.pathname === "/maid/skip" && request.method === "POST") {
    const body = await readJson(request);
    const turnId = typeof body?.turn_id === "string" ? body.turn_id : "";
    if (!turnId) return json({ error: "missing_turn_id" }, 400);
    const nowIso = isoFromMs(now());
    const resolved = await resolveOpenTurn(store, turnId, null, nowIso);
    if ("error" in resolved) return json({ error: resolved.error }, 409);
    await store.closeTurn(resolved.turn.id, "skipped", nowIso);
    return json({ ok: true, turn_id: resolved.turn.id, status: "skipped" });
  }

  if (url.pathname === "/maid/reply" && request.method === "POST") {
    const body = await readJson(request);
    const turnId = typeof body?.turn_id === "string" ? body.turn_id : null;
    const channelId =
      typeof body?.channel_id === "string" ? body.channel_id : null;
    const content = typeof body?.content === "string" ? body.content : "";
    const replyTo =
      typeof body?.reply_to_message_id === "string"
        ? body.reply_to_message_id
        : null;
    if (!content.trim()) return json({ error: "empty_content" }, 400);

    const nowMs = now();
    const nowIso = isoFromMs(nowMs);
    const resolved = await resolveOpenTurn(store, turnId, channelId, nowIso);
    if ("error" in resolved) return json({ error: resolved.error }, 409);

    const channel = await store.getChannel(resolved.turn.channel_id);
    if (!channel) return json({ error: "channel_not_found" }, 404);
    if (channel.mode === "off") return json({ error: "channel_off" }, 409);

    const config = mergeMaidConfig(await store.getConfigMap(), env);
    if (
      consecutiveLimitReached(
        channel.consecutive_maid_replies,
        config.consecutiveReplyLimit,
      )
    ) {
      return json({ error: "consecutive_limit" }, 429);
    }

    if (!discord) return json({ error: "maid_token_missing" }, 503);

    let repliedUserId: string | null = null;
    if (replyTo) {
      const logged = await store.getMessage(replyTo);
      repliedUserId = logged?.author_id ?? null;
      if (!repliedUserId) {
        try {
          const recent = await discord.listRecentMessages(channel.id, 50);
          repliedUserId =
            recent.find((message) => message.id === replyTo)?.author?.id ?? null;
        } catch {
          repliedUserId = null;
        }
      }
    }

    const chunks = splitDiscordContent(content);
    const posted: string[] = [];
    for (const [index, chunk] of chunks.entries()) {
      const mentions = maidAllowedMentions(index === 0 ? repliedUserId : null);
      const result = await discord.postMessage(channel.id, {
        content: chunk,
        replyToMessageId: index === 0 ? replyTo : null,
        repliedUserId: mentions.users[0] ?? null,
      });
      posted.push(result.id);
    }

    await store.incrementConsecutiveReplies(channel.id);
    await store.closeTurn(resolved.turn.id, "replied", nowIso);
    return json({
      ok: true,
      turn_id: resolved.turn.id,
      channel_id: channel.id,
      message_ids: posted,
    });
  }

  return json({ error: "not_found" }, 404);
}
