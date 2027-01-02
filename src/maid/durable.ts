import { DurableObject } from "cloudflare:workers";
import type { Env } from "../types";
import { MaidDiscordClient } from "./discord";
import {
  gatewayHeartbeatFresh,
  MAID_GATEWAY_HEARTBEAT_KEY,
  maidPollIntervalMs,
} from "./policy";
import { maidPollBlockedUntil, runMaidPollTick } from "./poll";
import { nextAlarmDelayMs } from "./rate-limit";
import { D1MaidStore } from "./store";

export class MaidPoller extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ensure" || url.pathname === "/maid/ensure") {
      await this.ensureAlarm();
      return new Response("ok");
    }
    return new Response("not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    let delay = maidPollIntervalMs(false);
    try {
      if (this.env.DISCORD_MAID_BOT_TOKEN) {
        const store = new D1MaidStore(this.env.DB);
        const discord = new MaidDiscordClient(this.env.DISCORD_MAID_BOT_TOKEN);
        try {
          await runMaidPollTick({ env: this.env, store, discord });
        } finally {
          const config = await store.getConfigMap();
          const interval = maidPollIntervalMs(
            gatewayHeartbeatFresh(
              config[MAID_GATEWAY_HEARTBEAT_KEY],
              Date.now(),
            ),
          );
          delay = nextAlarmDelayMs(
            interval,
            maidPollBlockedUntil(discord),
            Date.now(),
          );
        }
      }
    } catch (error) {
      console.error("maid poll alarm failed", error);
    }
    await this.ctx.storage.setAlarm(Date.now() + delay);
  }

  async ensureAlarm(): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current == null) {
      await this.ctx.storage.setAlarm(Date.now() + 1_000);
    }
  }
}

export async function ensureMaidPoller(env: Env): Promise<void> {
  if (!env.MAID_POLLER) return;
  const id = env.MAID_POLLER.idFromName("maid-poller");
  const stub = env.MAID_POLLER.get(id);
  await stub.fetch("https://maid-poller/ensure");
}
