import { isHttpsUrl } from "../policy";
import { unboundFetch } from "./discord";
import { MAID_WAKE_TIMEOUT_MS } from "./policy";
import type { MaidWakePayload } from "./types";

export type MaidWakeResult = {
  ok: boolean;
  status: number | null;
  error: string | null;
};

export async function postMaidWake(
  wakeUrl: string | undefined,
  wakeSecret: string | undefined,
  payload: MaidWakePayload,
  fetchImpl: typeof fetch = unboundFetch,
): Promise<MaidWakeResult> {
  if (!wakeUrl || !isHttpsUrl(wakeUrl)) {
    return { ok: false, status: null, error: "wake_url missing or not https" };
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (wakeSecret) headers.authorization = `Bearer ${wakeSecret}`;

  try {
    const response = await fetchImpl(wakeUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(MAID_WAKE_TIMEOUT_MS),
    });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `wake http ${response.status}`,
      };
    }
    return { ok: true, status: response.status, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "wake failed";
    return { ok: false, status: null, error: message };
  }
}
