import type { ActionJob } from "../engine/rule-engine.js";

export interface ObsClient {
  isConnected(): boolean;
  connect(): Promise<void>;
  setScene(sceneName: string): Promise<void>;
  setSourceVisible(sourceName: string, visible: boolean): Promise<void>;
  triggerHotkey?(hotkeyName: string): Promise<void>;
}

export interface ObsActionOptions {
  enabled?: boolean;
  allowedScenes?: string[];
  allowedSources?: string[];
  allowedHotkeys?: string[];
  timeoutMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  client?: ObsClient;
  now?: () => number;
}

export interface ObsActionResult {
  executed: boolean;
  command?: string;
  target?: string;
  reason?: string;
}

class UnconfiguredObsClient implements ObsClient {
  isConnected(): boolean {
    return false;
  }
  async connect(): Promise<void> {
    throw new Error("OBS WebSocket client is not configured");
  }
  async setScene(): Promise<void> {
    throw new Error("OBS WebSocket client is not configured");
  }
  async setSourceVisible(): Promise<void> {
    throw new Error("OBS WebSocket client is not configured");
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("timeout"));
    }, timeoutMs);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export class ObsActionHandler {
  private readonly enabled: boolean;
  private readonly allowedScenes: Set<string>;
  private readonly allowedSources: Set<string>;
  private readonly allowedHotkeys: Set<string>;
  private readonly timeoutMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly client: ObsClient;
  private readonly now: () => number;

  private reconnectAttempts = 0;
  private nextConnectAttemptAt = 0;
  private lastError: string | null = null;

  constructor(options: ObsActionOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.allowedScenes = new Set(
      (options.allowedScenes ?? []).map((s) => s.trim()).filter(Boolean),
    );
    this.allowedSources = new Set(
      (options.allowedSources ?? []).map((s) => s.trim()).filter(Boolean),
    );
    this.allowedHotkeys = new Set(
      (options.allowedHotkeys ?? []).map((h) => h.trim()).filter(Boolean),
    );
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 3000);
    this.baseBackoffMs = Math.max(50, options.baseBackoffMs ?? 1000);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? 30_000);
    this.client = options.client ?? new UnconfiguredObsClient();
    this.now = options.now ?? (() => Date.now());
  }

  getHealth(): { connected: boolean; reconnectAttempts: number; lastError: string | null } {
    return {
      connected: this.client.isConnected(),
      reconnectAttempts: this.reconnectAttempts,
      lastError: this.lastError,
    };
  }

  async handle(job: ActionJob): Promise<ObsActionResult> {
    if (job.actionType !== "obs_action") {
      return { executed: false, reason: "ignored_action_type" };
    }
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const command = typeof job.payload.command === "string" ? job.payload.command.trim() : "";
    if (
      command !== "set_scene" &&
      command !== "set_source_visible" &&
      command !== "set_source_visibility" &&
      command !== "trigger_hotkey"
    ) {
      return { executed: false, command, reason: "unsupported_command" };
    }

    if (command === "set_scene") {
      const sceneName = typeof job.payload.sceneName === "string" ? job.payload.sceneName.trim() : "";
      if (!sceneName || !this.allowedScenes.has(sceneName)) {
        return { executed: false, command, target: sceneName, reason: "scene_not_allowlisted" };
      }
      return this.executeWithReconnect(command, sceneName, () =>
        this.client.setScene(sceneName),
      );
    }

    if (command === "trigger_hotkey") {
      const hotkeyName =
        typeof job.payload.hotkeyName === "string" ? job.payload.hotkeyName.trim() : "";
      if (!hotkeyName || !this.allowedHotkeys.has(hotkeyName)) {
        return { executed: false, command, target: hotkeyName, reason: "hotkey_not_allowlisted" };
      }
      if (!this.client.triggerHotkey) {
        return { executed: false, command, target: hotkeyName, reason: "hotkey_unsupported" };
      }
      return this.executeWithReconnect(command, hotkeyName, () =>
        this.client.triggerHotkey!(hotkeyName),
      );
    }

    const sourceName =
      typeof job.payload.sourceName === "string" ? job.payload.sourceName.trim() : "";
    if (!sourceName || !this.allowedSources.has(sourceName)) {
      return { executed: false, command, target: sourceName, reason: "source_not_allowlisted" };
    }
    const visible = Boolean(job.payload.visible);
    return this.executeWithReconnect(command, sourceName, () =>
      this.client.setSourceVisible(sourceName, visible),
    );
  }

  private async executeWithReconnect(
    command: string,
    target: string,
    fn: () => Promise<void>,
  ): Promise<ObsActionResult> {
    const nowMs = this.now();

    if (!this.client.isConnected()) {
      if (nowMs < this.nextConnectAttemptAt) {
        return { executed: false, command, target, reason: "obs_unavailable" };
      }
      try {
        await withTimeout(this.client.connect(), this.timeoutMs);
        this.reconnectAttempts = 0;
        this.nextConnectAttemptAt = 0;
        this.lastError = null;
      } catch (err) {
        this.reconnectAttempts += 1;
        this.lastError = err instanceof Error ? err.message : String(err);
        const delay = Math.min(
          this.maxBackoffMs,
          this.baseBackoffMs * 2 ** (this.reconnectAttempts - 1),
        );
        this.nextConnectAttemptAt = nowMs + delay;
        return { executed: false, command, target, reason: "obs_unavailable" };
      }
    }

    try {
      await withTimeout(fn(), this.timeoutMs);
      return { executed: true, command, target };
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      const reason = this.lastError === "timeout" ? "timeout" : "obs_command_failed";
      return { executed: false, command, target, reason };
    }
  }
}
