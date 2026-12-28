import type { ActionJob } from "../engine/rule-engine.js";
import { interpolateTikFinityPlaceholders } from "../integrations/tikfinity-compat.ws.js";

export type GameBridgeTarget = "minecraft" | "gta5" | "roblox" | "custom";
export type FetchLike = typeof globalThis.fetch;

export interface GameBridgeActionOptions {
  enabled?: boolean;
  target?: GameBridgeTarget;
  relayUrl?: string;
  allowedHosts?: string[];
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxActionsPerMinute?: number;
  fetchFn?: FetchLike;
  now?: () => number;
  randomFn?: () => number;
}

export interface GameBridgeActionResult {
  executed: boolean;
  target?: GameBridgeTarget;
  statusCode?: number;
  attempts?: number;
  reason?: string;
}

const VALID_TARGETS = new Set<GameBridgeTarget>(["minecraft", "gta5", "roblox", "custom"]);
const ONE_MINUTE_MS = 60_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatGameBridgePayload(
  target: GameBridgeTarget,
  job: ActionJob,
): Record<string, unknown> {
  const rawCommand =
    typeof job.payload.command === "string" ? job.payload.command.trim() : "";
  const command = interpolateTikFinityPlaceholders(rawCommand, job);
  const args =
    typeof job.payload.args === "object" && job.payload.args !== null
      ? (job.payload.args as Record<string, unknown>)
      : {};

  const base = {
    jobId: job.jobId,
    ruleId: job.ruleId,
    eventId: job.eventId,
    sessionId: job.sessionId,
    target,
    userId: job.userId,
    command,
    args,
  };

  switch (target) {
    case "minecraft":
      return { ...base, protocol: "mc-relay-v1", mcCommand: command };
    case "gta5":
      return { ...base, protocol: "gta5-relay-v1", action: command };
    case "roblox":
      return { ...base, protocol: "roblox-relay-v1", remoteEvent: command };
    default:
      return { ...base, protocol: "custom-relay-v1", payload: job.payload };
  }
}

export class GameBridgeActionHandler {
  private readonly enabled: boolean;
  private readonly defaultTarget: GameBridgeTarget;
  private readonly defaultRelayUrl: string;
  private readonly allowedHosts: Set<string>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxActionsPerMinute: number;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly randomFn: () => number;
  private readonly recentTimestamps: number[] = [];

  constructor(options: GameBridgeActionOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.defaultTarget = options.target ?? "custom";
    this.defaultRelayUrl = options.relayUrl ?? "http://127.0.0.1:4567/relay";
    this.allowedHosts = new Set(
      (options.allowedHosts ?? ["127.0.0.1", "localhost"])
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    );
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 3000);
    this.maxRetries = Math.max(0, Math.min(5, options.maxRetries ?? 2));
    this.baseBackoffMs = Math.max(10, options.baseBackoffMs ?? 150);
    this.maxActionsPerMinute = Math.max(1, options.maxActionsPerMinute ?? 30);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.randomFn = options.randomFn ?? Math.random;
  }

  private pruneWindow(nowMs: number): void {
    while (
      this.recentTimestamps.length > 0 &&
      nowMs - (this.recentTimestamps[0] ?? 0) >= ONE_MINUTE_MS
    ) {
      this.recentTimestamps.shift();
    }
  }

  async handle(job: ActionJob): Promise<GameBridgeActionResult> {
    if (job.actionType !== "game_bridge_action") {
      return { executed: false, reason: "ignored_action_type" };
    }
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const rawTarget =
      typeof job.payload.target === "string" ? job.payload.target.trim().toLowerCase() : this.defaultTarget;
    if (!VALID_TARGETS.has(rawTarget as GameBridgeTarget)) {
      return { executed: false, reason: "invalid_target" };
    }
    const target = rawTarget as GameBridgeTarget;

    const rawUrl =
      typeof job.payload.relayUrl === "string" && job.payload.relayUrl.trim().length > 0
        ? job.payload.relayUrl.trim()
        : this.defaultRelayUrl;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return { executed: false, target, reason: "invalid_url" };
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return { executed: false, target, reason: "unsupported_protocol" };
    }

    const hostname = parsedUrl.hostname.toLowerCase();
    const host = parsedUrl.host.toLowerCase();
    if (!this.allowedHosts.has(hostname) && !this.allowedHosts.has(host)) {
      return { executed: false, target, reason: "relay_not_allowlisted" };
    }

    const nowMs = this.now();
    this.pruneWindow(nowMs);
    if (this.recentTimestamps.length >= this.maxActionsPerMinute) {
      return { executed: false, target, reason: "rate_limited_per_minute" };
    }

    const body = JSON.stringify(formatGameBridgePayload(target, job));
    const totalAttempts = this.maxRetries + 1;
    let lastReason = "request_failed";
    let lastStatus: number | undefined;

    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchFn(parsedUrl.toString(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-wearetik-job-id": job.jobId,
            "x-wearetik-rule-id": job.ruleId,
            "x-wearetik-target": target,
          },
          body,
          signal: controller.signal,
        });
        clearTimeout(timer);
        lastStatus = res.status;

        if (res.ok) {
          this.recentTimestamps.push(nowMs);
          return { executed: true, target, statusCode: res.status, attempts: attempt };
        }

        if (res.status >= 400 && res.status < 500) {
          return {
            executed: false,
            target,
            statusCode: res.status,
            attempts: attempt,
            reason: `http_${res.status}`,
          };
        }

        lastReason = `http_${res.status}`;
      } catch (err) {
        clearTimeout(timer);
        lastReason =
          err instanceof Error && err.name === "AbortError"
            ? "timeout"
            : "network_error";
      }

      if (attempt < totalAttempts) {
        const exp = this.baseBackoffMs * 2 ** (attempt - 1);
        const jitter = Math.round(exp * 0.25 * Math.max(0, Math.min(1, this.randomFn())));
        await sleep(exp + jitter);
      }
    }

    return {
      executed: false,
      target,
      statusCode: lastStatus,
      attempts: totalAttempts,
      reason: lastReason,
    };
  }
}

export async function executeGameBridgeAction(
  job: ActionJob,
  deps: GameBridgeActionOptions = {},
): Promise<GameBridgeActionResult> {
  return new GameBridgeActionHandler(deps).handle(job);
}
