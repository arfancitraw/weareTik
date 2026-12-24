import crypto from "node:crypto";
import fs from "node:fs";
import readline from "node:readline";
import {
  isLiveEventType,
  type ConnectionState,
  type EventSource,
  type LiveEvent,
  type LiveEventUser,
  type RoomStatusPayload,
} from "./event-source.js";

export interface ReplayAdapterOptions {
  filePath: string;
  sessionId: string;
  intervalMs: number;
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseUser(value: unknown): LiveEventUser | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  const userId = typeof obj.userId === "string" ? obj.userId : "";
  const uniqueId = typeof obj.uniqueId === "string" ? obj.uniqueId : "";
  const nickname = typeof obj.nickname === "string" ? obj.nickname : uniqueId;
  if (!userId && !uniqueId && !nickname) return undefined;
  return {
    userId: userId || uniqueId,
    uniqueId: uniqueId || userId,
    nickname: nickname || uniqueId || userId,
  };
}

export class ReplayAdapter implements EventSource {
  readonly mode = "replay" as const;

  private status: ConnectionState = "idle";
  private readonly eventHandlers = new Set<(event: LiveEvent) => void>();
  private readonly statusHandlers = new Set<(status: RoomStatusPayload) => void>();
  private stopped = false;
  private abortController: AbortController | null = null;
  private replayTask: Promise<void> | null = null;

  constructor(private readonly options: ReplayAdapterOptions) {}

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
    if (!fs.existsSync(this.options.filePath)) {
      this.emitStatus("error", `Replay file not found: ${this.options.filePath}`);
      throw new Error(`Replay file not found: ${this.options.filePath}`);
    }

    this.stopped = false;
    this.abortController = new AbortController();
    this.emitStatus("connecting", `Loading replay fixture ${this.options.filePath}`);
    this.emitStatus("connected", "Replay started");

    this.replayTask = this.runReplay(this.abortController.signal);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.abortController?.abort();
    if (this.replayTask) {
      await this.replayTask.catch(() => undefined);
      this.replayTask = null;
    }
    if (this.status !== "disconnected") {
      this.emitStatus("disconnected", "Replay stopped");
    }
  }

  private async runReplay(signal: AbortSignal): Promise<void> {
    const stream = fs.createReadStream(this.options.filePath, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let lineNumber = 0;

    try {
      for await (const rawLine of rl) {
        if (signal.aborted || this.stopped) break;
        lineNumber += 1;
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;

        const parsed = this.parseLine(line, lineNumber);
        if (!parsed) continue;

        if (parsed.type === "room_status") {
          const stateCandidate = parsed.payload.state;
          const messageCandidate =
            typeof parsed.payload.message === "string"
              ? parsed.payload.message
              : undefined;
          if (typeof stateCandidate === "string") {
            this.status = stateCandidate as ConnectionState;
            this.emitRawStatus({ state: this.status, message: messageCandidate });
          }
        }

        for (const handler of this.eventHandlers) {
          handler(parsed);
        }

        if (this.options.intervalMs > 0 && !signal.aborted && !this.stopped) {
          await this.sleep(this.options.intervalMs, signal);
        }
      }
    } finally {
      rl.close();
      stream.destroy();
      if (!this.stopped && this.status !== "disconnected") {
        this.emitStatus("disconnected", "Replay completed (EOF)");
      }
    }
  }

  private parseLine(line: string, lineNumber: number): LiveEvent | null {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      console.warn(`[replay] Skipping malformed JSON at line ${lineNumber}`);
      return null;
    }

    const obj = asObject(raw);
    if (!isLiveEventType(obj.type)) {
      console.warn(`[replay] Skipping line ${lineNumber}: invalid event type`);
      return null;
    }

    const eventId =
      typeof obj.eventId === "string" && obj.eventId.trim().length > 0
        ? obj.eventId.trim()
        : `replay-${crypto.randomUUID()}`;
    const timestamp =
      typeof obj.timestamp === "string" && obj.timestamp.trim().length > 0
        ? obj.timestamp.trim()
        : new Date().toISOString();
    const sessionId =
      typeof obj.sessionId === "string" && obj.sessionId.trim().length > 0
        ? obj.sessionId.trim()
        : this.options.sessionId;

    return {
      eventId,
      type: obj.type,
      sessionId,
      timestamp,
      source: "replay",
      user: parseUser(obj.user),
      payload: asObject(obj.payload),
    };
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private emitStatus(state: ConnectionState, message?: string): void {
    this.status = state;
    this.emitRawStatus({ state, message });
  }

  private emitRawStatus(status: RoomStatusPayload): void {
    for (const handler of this.statusHandlers) {
      handler(status);
    }
  }
}
