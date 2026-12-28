import type { ActionJob } from "../engine/rule-engine.js";
import { interpolateTikFinityPlaceholders } from "../integrations/tikfinity-compat.ws.js";

export type FetchLike = typeof globalThis.fetch;

export interface WebhookActionOptions {
  enabled?: boolean;
  allowedHosts?: string[];
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  rateLimitMs?: number;
  fetchFn?: FetchLike;
  now?: () => number;
  randomFn?: () => number;
}

export interface WebhookActionResult {
  executed: boolean;
  statusCode?: number;
  attempts?: number;
  reason?: string;
}

const SENSITIVE_HEADER_PATTERN = /(authorization|api[-_]?key|cookie|token|secret)/i;

export function redactHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    redacted[k] = SENSITIVE_HEADER_PATTERN.test(k) ? "[REDACTED]" : v;
  }
  return redacted;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WebhookActionHandler {
  private readonly enabled: boolean;
  private readonly allowedHosts: Set<string>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly rateLimitMs: number;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly randomFn: () => number;
  private readonly lastSentByHost = new Map<string, number>();

  constructor(options: WebhookActionOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.allowedHosts = new Set(
      (options.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean),
    );
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 5000);
    this.maxRetries = Math.max(0, Math.min(5, options.maxRetries ?? 2));
    this.baseBackoffMs = Math.max(10, options.baseBackoffMs ?? 150);
    this.rateLimitMs = Math.max(0, options.rateLimitMs ?? 0);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.randomFn = options.randomFn ?? Math.random;
  }

  async handle(job: ActionJob): Promise<WebhookActionResult> {
    if (job.actionType !== "webhook_post") {
      return { executed: false, reason: "ignored_action_type" };
    }
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const rawUrl = job.payload.url;
    if (typeof rawUrl !== "string" || !rawUrl.trim()) {
      return { executed: false, reason: "missing_url" };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl.trim());
    } catch {
      return { executed: false, reason: "invalid_url" };
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return { executed: false, reason: "unsupported_protocol" };
    }

    const hostname = parsedUrl.hostname.toLowerCase();
    const host = parsedUrl.host.toLowerCase();
    if (!this.allowedHosts.has(hostname) && !this.allowedHosts.has(host)) {
      return { executed: false, reason: "url_not_allowlisted" };
    }

    if (this.rateLimitMs > 0) {
      const lastSent = this.lastSentByHost.get(host);
      if (lastSent !== undefined && this.now() - lastSent < this.rateLimitMs) {
        return { executed: false, reason: "rate_limited" };
      }
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-wearetik-job-id": job.jobId,
      "x-wearetik-rule-id": job.ruleId,
    };
    if (typeof job.payload.headers === "object" && job.payload.headers !== null) {
      for (const [k, v] of Object.entries(job.payload.headers as Record<string, unknown>)) {
        if (typeof v === "string") {
          headers[k] = v;
        }
      }
    }

    let body: string;
    if (typeof job.payload.bodyTemplate === "string") {
      body = interpolateTikFinityPlaceholders(job.payload.bodyTemplate, job);
    } else {
      body = JSON.stringify({
        eventId: job.eventId,
        ruleId: job.ruleId,
        sessionId: job.sessionId,
        data: job.payload.body ?? job.payload.eventPayload ?? {},
      });
    }

    const totalAttempts = this.maxRetries + 1;
    let lastReason = "request_failed";
    let lastStatus: number | undefined;

    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchFn(parsedUrl.toString(), {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
        });
        clearTimeout(timer);
        lastStatus = res.status;

        if (res.ok) {
          this.lastSentByHost.set(host, this.now());
          return { executed: true, statusCode: res.status, attempts: attempt };
        }

        // Do not retry 4xx client errors
        if (res.status >= 400 && res.status < 500) {
          return {
            executed: false,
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
      statusCode: lastStatus,
      attempts: totalAttempts,
      reason: lastReason,
    };
  }
}

export async function executeWebhookAction(
  job: ActionJob,
  options: WebhookActionOptions = {},
): Promise<WebhookActionResult> {
  return new WebhookActionHandler(options).handle(job);
}
