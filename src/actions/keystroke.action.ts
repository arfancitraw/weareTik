import { execFile } from "node:child_process";
import type { ActionJob } from "../engine/rule-engine.js";

export interface KeystrokeSender {
  sendKey(key: string): Promise<void>;
}

export interface KeystrokeDriver {
  tap(key: string): Promise<void>;
  hold(key: string, durationMs: number): Promise<void>;
}

export interface KeystrokeActionOptions {
  enabled?: boolean;
  allowedKeys?: string[];
  rateLimitMs?: number;
  maxHoldMs?: number;
  maxActionsPerMinute?: number;
  sender?: KeystrokeSender;
  driver?: KeystrokeDriver;
  now?: () => number;
}

export interface KeystrokeActionResult {
  executed: boolean;
  key?: string;
  mode?: "tap" | "hold";
  durationMs?: number;
  reason?: string;
}

const VALID_KEY_PATTERN = /^[A-Za-z0-9]{1,12}$/;
const MIN_HOLD_MS = 10;
const ONE_MINUTE_MS = 60_000;

export class OsKeystrokeSender implements KeystrokeSender {
  async sendKey(key: string): Promise<void> {
    if (process.platform === "win32") {
      await new Promise<void>((resolve, reject) => {
        execFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait($env:WEARETIK_KEY)",
          ],
          {
            timeout: 5000,
            windowsHide: true,
            env: { ...process.env, WEARETIK_KEY: key },
          },
          (err) => {
            if (err) reject(err);
            else resolve();
          },
        );
      });
      return;
    }

    throw new Error(`OS keystroke sending not configured for platform "${process.platform}"`);
  }
}

class SenderToDriverAdapter implements KeystrokeDriver {
  constructor(private readonly sender: KeystrokeSender) {}

  async tap(key: string): Promise<void> {
    await this.sender.sendKey(key);
  }

  async hold(key: string, durationMs: number): Promise<void> {
    await this.sender.sendKey(key);
    await new Promise((resolve) => setTimeout(resolve, durationMs));
  }
}

export class KeystrokeActionHandler {
  private readonly enabled: boolean;
  private readonly allowedKeys: Set<string>;
  private readonly rateLimitMs: number;
  private readonly maxHoldMs: number;
  private readonly maxActionsPerMinute: number;
  private readonly driver: KeystrokeDriver;
  private readonly now: () => number;

  private lastSentMs: number | undefined;
  private readonly recentTimestamps: number[] = [];

  constructor(options: KeystrokeActionOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.allowedKeys = new Set(
      (options.allowedKeys ?? []).map((k) => k.trim().toUpperCase()).filter(Boolean),
    );
    this.rateLimitMs = Math.max(0, options.rateLimitMs ?? 500);
    this.maxHoldMs = Math.max(50, Math.min(5000, options.maxHoldMs ?? 2000));
    this.maxActionsPerMinute = Math.max(1, options.maxActionsPerMinute ?? 30);
    this.driver = options.driver ?? new SenderToDriverAdapter(options.sender ?? new OsKeystrokeSender());
    this.now = options.now ?? (() => Date.now());
  }

  private pruneWindow(nowMs: number): void {
    while (
      this.recentTimestamps.length > 0 &&
      nowMs - (this.recentTimestamps[0] ?? 0) >= ONE_MINUTE_MS
    ) {
      this.recentTimestamps.shift();
    }
  }

  async handle(job: ActionJob): Promise<KeystrokeActionResult> {
    if (job.actionType !== "keystroke_send") {
      return { executed: false, reason: "ignored_action_type" };
    }
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const rawKey = job.payload.key;
    if (typeof rawKey !== "string") {
      return { executed: false, reason: "missing_key" };
    }

    const key = rawKey.trim();
    if (!VALID_KEY_PATTERN.test(key)) {
      return { executed: false, reason: "invalid_key" };
    }

    if (!this.allowedKeys.has(key.toUpperCase())) {
      return { executed: false, key, reason: "key_not_allowlisted" };
    }

    const nowMs = this.now();
    if (
      this.rateLimitMs > 0 &&
      this.lastSentMs !== undefined &&
      nowMs - this.lastSentMs < this.rateLimitMs
    ) {
      return { executed: false, key, reason: "rate_limited" };
    }

    this.pruneWindow(nowMs);
    if (this.recentTimestamps.length >= this.maxActionsPerMinute) {
      return { executed: false, key, reason: "rate_limited_per_minute" };
    }

    const rawDuration = job.payload.durationMs ?? job.payload.holdDurationMs;
    const isHold = typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0;
    const clampedDurationMs = isHold
      ? Math.max(MIN_HOLD_MS, Math.min(this.maxHoldMs, Math.round(rawDuration)))
      : undefined;

    try {
      if (isHold && clampedDurationMs !== undefined) {
        await this.driver.hold(key, clampedDurationMs);
      } else {
        await this.driver.tap(key);
      }
      this.lastSentMs = nowMs;
      this.recentTimestamps.push(nowMs);
      return {
        executed: true,
        key,
        mode: isHold ? "hold" : "tap",
        durationMs: clampedDurationMs,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[keystroke] Failed to send key "${key}": ${msg}`);
      return {
        executed: false,
        key,
        mode: isHold ? "hold" : "tap",
        durationMs: clampedDurationMs,
        reason: "sender_error",
      };
    }
  }
}

export async function executeKeystrokeAction(
  job: ActionJob,
  deps: KeystrokeActionOptions = {},
): Promise<KeystrokeActionResult> {
  return new KeystrokeActionHandler(deps).handle(job);
}
