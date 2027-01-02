export type RateLimitSnapshot = {
  remaining: number | null;
  resetAfterMs: number | null;
  retryAfterMs: number | null;
  global: boolean;
};

export class DiscordRateLimitError extends Error {
  readonly retryAfterMs: number;
  readonly global: boolean;

  constructor(retryAfterMs: number, global: boolean) {
    super(`discord rate limited for ${retryAfterMs}ms`);
    this.name = "DiscordRateLimitError";
    this.retryAfterMs = retryAfterMs;
    this.global = global;
  }
}

function headerNumber(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function parseRetryAfterMs(
  headers: Headers,
  body: unknown,
): number | null {
  if (body && typeof body === "object" && "retry_after" in body) {
    const value = Number((body as { retry_after?: unknown }).retry_after);
    if (Number.isFinite(value) && value >= 0) return Math.ceil(value * 1000);
  }
  const header = headerNumber(headers, "retry-after");
  if (header != null && header >= 0) return Math.ceil(header * 1000);
  const resetAfter = headerNumber(headers, "x-ratelimit-reset-after");
  if (resetAfter != null && resetAfter >= 0) return Math.ceil(resetAfter * 1000);
  return null;
}

export function readRateLimitSnapshot(
  status: number,
  headers: Headers,
  body: unknown,
): RateLimitSnapshot {
  const remaining = headerNumber(headers, "x-ratelimit-remaining");
  const resetAfter = headerNumber(headers, "x-ratelimit-reset-after");
  const globalHeader = headers.get("x-ratelimit-global");
  const bodyGlobal =
    Boolean(body && typeof body === "object" && "global" in body) &&
    Boolean((body as { global?: unknown }).global);
  return {
    remaining,
    resetAfterMs:
      resetAfter != null && resetAfter >= 0 ? Math.ceil(resetAfter * 1000) : null,
    retryAfterMs: status === 429 ? parseRetryAfterMs(headers, body) : null,
    global: globalHeader === "true" || bodyGlobal,
  };
}

export function bucketWaitMs(snapshot: RateLimitSnapshot): number {
  if (snapshot.retryAfterMs != null) return snapshot.retryAfterMs;
  if (
    snapshot.remaining === 0 &&
    snapshot.resetAfterMs != null &&
    snapshot.resetAfterMs > 0
  ) {
    return snapshot.resetAfterMs;
  }
  return 0;
}

export class DiscordRateLimiter {
  private blockedUntil = 0;
  private buckets = new Map<string, number>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
    private readonly maxInlineWaitMs = 2_000,
  ) {}

  blockedUntilMs(): number {
    return this.blockedUntil;
  }

  async beforeRequest(bucketKey: string): Promise<void> {
    const now = this.now();
    const waitUntil = Math.max(
      this.blockedUntil,
      this.buckets.get(bucketKey) ?? 0,
    );
    const waitMs = waitUntil - now;
    if (waitMs <= 0) return;
    if (waitMs > this.maxInlineWaitMs) {
      throw new DiscordRateLimitError(waitMs, waitUntil === this.blockedUntil);
    }
    await this.sleep(waitMs);
  }

  observe(bucketKey: string, status: number, headers: Headers, body: unknown): void {
    const snapshot = readRateLimitSnapshot(status, headers, body);
    const waitMs = bucketWaitMs(snapshot);
    if (waitMs <= 0) return;
    const until = this.now() + waitMs;
    if (snapshot.global || status === 429) {
      this.blockedUntil = Math.max(this.blockedUntil, until);
    }
    this.buckets.set(bucketKey, Math.max(this.buckets.get(bucketKey) ?? 0, until));
  }
}

export function nextAlarmDelayMs(
  pollIntervalMs: number,
  blockedUntilMs: number,
  nowMs: number,
): number {
  const backoff = Math.max(0, blockedUntilMs - nowMs);
  return Math.max(pollIntervalMs, backoff);
}
