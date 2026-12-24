import type {
  ConnectionState,
  EventSource,
  LiveEvent,
  RoomStatusPayload,
} from "./event-source.js";

export interface TikTokLiveAdapterOptions {
  username: string;
  sessionId: string;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

/**
 * Stubbed TikTok LIVE connector for Issue #01.
 * No external TikTok SDK package is wired yet (scheduled for Issue #05).
 */
export class TikTokLiveAdapter implements EventSource {
  readonly mode = "tiktok-live" as const;

  private status: ConnectionState = "idle";
  private readonly eventHandlers = new Set<(event: LiveEvent) => void>();
  private readonly statusHandlers = new Set<(status: RoomStatusPayload) => void>();
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: TikTokLiveAdapterOptions) {}

  getStatus(): ConnectionState {
    return this.status;
  }

  onEvent(handler: (event: LiveEvent) => void): () => void {
    this.eventHandlers.add(handler);
    return () => {
      this.eventHandlers.delete(handler);
    };
  }

  onStatus(handler: (status: RoomStatusPayload) => void): () => void {
    this.statusHandlers.add(handler);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  async start(): Promise<void> {
    await this.connect();
  }

  async stop(): Promise<void> {
    await this.disconnect();
  }

  protected async connect(): Promise<void> {
    this.emitStatus(
      "disconnected",
      `TikTokLiveAdapter stubbed in Issue #01 (username="${this.options.username || "unset"}")`,
    );
  }

  protected scheduleReconnect(attempt: number): number {
    const base = this.options.baseBackoffMs ?? 1000;
    const max = this.options.maxBackoffMs ?? 30_000;
    const delayMs = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
    this.emitStatus("reconnecting", `Reconnect stub scheduled in ${delayMs}ms`, attempt);
    return delayMs;
  }

  protected async disconnect(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.emitStatus("disconnected", "TikTokLiveAdapter stopped");
  }

  private emitStatus(
    state: ConnectionState,
    message?: string,
    attempt?: number,
  ): void {
    this.status = state;
    const payload: RoomStatusPayload = { state, message, attempt };
    for (const handler of this.statusHandlers) {
      handler(payload);
    }
  }
}
