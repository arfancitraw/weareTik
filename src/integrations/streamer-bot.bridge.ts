import type { ActionJob } from "../engine/rule-engine.js";

export interface StreamerBotSocket {
  isOpen(): boolean;
  connect(): Promise<void>;
  send(data: string): Promise<void> | void;
  close(): Promise<void> | void;
  onMessage?(handler: (data: string) => void): void;
  onClose?(handler: () => void): void;
}

export type StreamerBotSocketFactory = (wsUrl: string) => StreamerBotSocket;

export interface StreamerBotBridgeOptions {
  enabled?: boolean;
  wsUrl?: string;
  timeoutMs?: number;
  actionAllowlist?: string[];
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  socketFactory?: StreamerBotSocketFactory;
  now?: () => number;
}

export interface StreamerBotDispatchResult {
  executed: boolean;
  actionName?: string;
  reason?: string;
}

interface PendingAck {
  resolve: (ok: boolean) => void;
  timer: NodeJS.Timeout;
}

export class StreamerBotBridge {
  private readonly enabled: boolean;
  private readonly wsUrl: string;
  private readonly timeoutMs: number;
  private readonly actionAllowlist: Set<string>;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly socketFactory?: StreamerBotSocketFactory;
  private readonly now: () => number;

  private socket: StreamerBotSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopped = false;
  private readonly pendingAcks = new Map<string, PendingAck>();

  constructor(options: StreamerBotBridgeOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.wsUrl = options.wsUrl ?? "ws://127.0.0.1:8081";
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 3000);
    this.actionAllowlist = new Set(
      (options.actionAllowlist ?? []).map((a) => a.trim()).filter(Boolean),
    );
    this.baseBackoffMs = Math.max(20, options.baseBackoffMs ?? 1000);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? 30_000);
    this.socketFactory = options.socketFactory;
    this.now = options.now ?? (() => Date.now());
  }

  getReconnectAttempts(): number {
    return this.reconnectAttempts;
  }

  isConnected(): boolean {
    return this.socket?.isOpen() ?? false;
  }

  async connect(): Promise<boolean> {
    if (!this.enabled) return false;
    if (!this.socketFactory) return false;
    this.stopped = false;

    if (!this.socket) {
      this.socket = this.socketFactory(this.wsUrl);
      this.socket.onMessage?.((raw) => this.handleMessage(raw));
      this.socket.onClose?.(() => {
        if (!this.stopped) {
          this.scheduleReconnect();
        }
      });
    }

    try {
      await this.socket.connect();
      this.reconnectAttempts = 0;
      return true;
    } catch {
      this.scheduleReconnect();
      return false;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer || !this.enabled) return;
    this.reconnectAttempts += 1;
    const delay = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * 2 ** (this.reconnectAttempts - 1),
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private handleMessage(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as { id?: string; status?: string };
      if (typeof parsed.id === "string") {
        const ack = this.pendingAcks.get(parsed.id);
        if (ack) {
          clearTimeout(ack.timer);
          this.pendingAcks.delete(parsed.id);
          ack.resolve(parsed.status !== "error");
        }
      }
    } catch {
      // Ignore malformed messages from bridge
    }
  }

  async dispatchAction(
    job: ActionJob,
    options: { awaitAck?: boolean } = {},
  ): Promise<StreamerBotDispatchResult> {
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const actionName =
      typeof job.payload.actionName === "string"
        ? job.payload.actionName.trim()
        : typeof job.payload.action === "string"
          ? job.payload.action.trim()
          : "";
    if (!actionName || !this.actionAllowlist.has(actionName)) {
      return { executed: false, actionName, reason: "action_not_allowlisted" };
    }

    if (!this.socket || !this.socket.isOpen()) {
      const connected = await this.connect();
      if (!connected || !this.socket || !this.socket.isOpen()) {
        return { executed: false, actionName, reason: "bridge_offline" };
      }
    }

    const envelope = {
      request: "DoAction",
      id: job.jobId,
      ruleId: job.ruleId,
      eventId: job.eventId,
      timestamp: this.now(),
      action: { name: actionName },
      args: job.payload.args ?? {},
    };

    try {
      await this.socket.send(JSON.stringify(envelope));
    } catch {
      return { executed: false, actionName, reason: "send_error" };
    }

    if (options.awaitAck) {
      const ackOk = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingAcks.delete(job.jobId);
          resolve(false);
        }, this.timeoutMs);
        this.pendingAcks.set(job.jobId, { resolve, timer });
      });
      if (!ackOk) {
        return { executed: false, actionName, reason: "ack_timeout_or_error" };
      }
    }

    return { executed: true, actionName };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const [id, ack] of this.pendingAcks.entries()) {
      clearTimeout(ack.timer);
      ack.resolve(false);
      this.pendingAcks.delete(id);
    }
    if (this.socket) {
      try {
        await this.socket.close();
      } catch {
        // Ignore teardown errors
      }
      this.socket = null;
    }
  }
}
