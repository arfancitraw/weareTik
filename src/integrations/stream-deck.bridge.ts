export type StreamDeckBridgeMode = "ws_hub" | "webhook";
export type FetchLike = typeof globalThis.fetch;

export interface StreamDeckWsBroadcaster {
  broadcastBridgeEvent(channel: string, data: Record<string, unknown>): void;
}

export interface StreamDeckBridgeOptions {
  enabled?: boolean;
  bridgeMode?: StreamDeckBridgeMode;
  allowLanBind?: boolean;
  rateLimitPerSec?: number;
  webhookUrl?: string;
  timeoutMs?: number;
  wsBroadcaster?: StreamDeckWsBroadcaster;
  fetchFn?: FetchLike;
  now?: () => number;
}

export interface StreamDeckEmitResult {
  executed: boolean;
  mode?: StreamDeckBridgeMode;
  reason?: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export class StreamDeckBridge {
  private readonly enabled: boolean;
  private readonly bridgeMode: StreamDeckBridgeMode;
  private readonly allowLanBind: boolean;
  private readonly rateLimitPerSec: number;
  private readonly webhookUrl: string;
  private readonly timeoutMs: number;
  private readonly wsBroadcaster?: StreamDeckWsBroadcaster;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly recentTimestamps: number[] = [];

  constructor(options: StreamDeckBridgeOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.bridgeMode = options.bridgeMode ?? "ws_hub";
    this.allowLanBind = options.allowLanBind ?? false;
    this.rateLimitPerSec = Math.max(1, options.rateLimitPerSec ?? 5);
    this.webhookUrl = options.webhookUrl ?? "http://127.0.0.1:4568/stream-deck";
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 2000);
    this.wsBroadcaster = options.wsBroadcaster;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
  }

  private pruneWindow(nowMs: number): void {
    while (
      this.recentTimestamps.length > 0 &&
      nowMs - (this.recentTimestamps[0] ?? 0) >= 1000
    ) {
      this.recentTimestamps.shift();
    }
  }

  async emitTrigger(
    buttonId: string,
    payload: Record<string, unknown> = {},
  ): Promise<StreamDeckEmitResult> {
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const nowMs = this.now();
    this.pruneWindow(nowMs);
    if (this.recentTimestamps.length >= this.rateLimitPerSec) {
      return { executed: false, mode: this.bridgeMode, reason: "rate_limited" };
    }

    const envelope = {
      buttonId,
      timestamp: nowMs,
      ...payload,
    };

    if (this.bridgeMode === "ws_hub") {
      if (!this.wsBroadcaster) {
        return { executed: false, mode: "ws_hub", reason: "ws_hub_not_configured" };
      }
      this.wsBroadcaster.broadcastBridgeEvent("bridge:stream_deck", envelope);
      this.recentTimestamps.push(nowMs);
      return { executed: true, mode: "ws_hub" };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(this.webhookUrl);
    } catch {
      return { executed: false, mode: "webhook", reason: "invalid_url" };
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return { executed: false, mode: "webhook", reason: "unsupported_protocol" };
    }

    const hostname = parsedUrl.hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.has(hostname) && !this.allowLanBind) {
      return { executed: false, mode: "webhook", reason: "lan_bind_disallowed" };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(parsedUrl.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(envelope),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        return { executed: false, mode: "webhook", reason: `http_${res.status}` };
      }
      this.recentTimestamps.push(nowMs);
      return { executed: true, mode: "webhook" };
    } catch (err) {
      clearTimeout(timer);
      const reason =
        err instanceof Error && err.name === "AbortError"
          ? "timeout"
          : "webhook_error";
      return { executed: false, mode: "webhook", reason };
    }
  }
}
