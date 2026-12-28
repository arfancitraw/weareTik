import crypto from "node:crypto";
import type {
  ConnectionState,
  EventSource,
  LiveEvent,
  LiveEventType,
  LiveEventUser,
  RoomStatusPayload,
} from "./event-source.js";

export interface WebcastClientLike {
  connect(): Promise<unknown>;
  disconnect(): Promise<void> | void;
  on(event: string, handler: (...args: unknown[]) => void): void;
  off?(event: string, handler: (...args: unknown[]) => void): void;
  removeAllListeners?(): void;
}

export type WebcastClientFactory = (
  username: string,
) => Promise<WebcastClientLike> | WebcastClientLike;

export interface GiftCacheEntryLike {
  giftId: string;
  name: string;
  diamondCount: number;
  iconPath?: string;
}

export interface GiftCacheStore {
  getGiftCache(giftId: string): GiftCacheEntryLike | null;
  upsertGiftCache(entry: GiftCacheEntryLike): void;
}

export interface TikTokLiveAdapterOptions {
  username: string;
  sessionId: string;
  giftCache?: GiftCacheStore;
  clientFactory?: WebcastClientFactory;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxReconnectAttempts?: number;
  randomFn?: () => number;
}

export function normalizeTikTokUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

export function calculateBackoffMs(
  attempt: number,
  baseMs: number,
  maxMs: number,
  randomFn: () => number = Math.random,
): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.round(exp * 0.25 * Math.max(0, Math.min(1, randomFn())));
  return Math.min(maxMs, exp + jitter);
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function extractUser(raw: Record<string, unknown>): LiveEventUser | undefined {
  const nested = asObject(raw.user);
  const src = Object.keys(nested).length > 0 ? nested : raw;

  const userId = String(src.userId ?? src.id ?? "").trim();
  const uniqueId = String(src.uniqueId ?? src.username ?? "").trim();
  const nickname = String(src.nickname ?? uniqueId ?? userId).trim();

  if (!userId && !uniqueId && !nickname) return undefined;

  const profilePictureUrl =
    typeof src.profilePictureUrl === "string" && src.profilePictureUrl.trim().length > 0
      ? src.profilePictureUrl.trim()
      : typeof asObject(src.profilePicture).url === "object" &&
          Array.isArray(asObject(src.profilePicture).url) &&
          typeof (asObject(src.profilePicture).url as unknown[])[0] === "string"
        ? String((asObject(src.profilePicture).url as unknown[])[0])
        : undefined;

  const isModerator =
    typeof src.isModerator === "boolean"
      ? src.isModerator
      : typeof raw.isModerator === "boolean"
        ? raw.isModerator
        : undefined;
  const isSubscriber =
    typeof src.isSubscriber === "boolean"
      ? src.isSubscriber
      : typeof raw.isSubscriber === "boolean"
        ? raw.isSubscriber
        : undefined;
  const rawTeamLevel = src.teamMemberLevel ?? raw.teamMemberLevel;
  const teamLevel =
    typeof rawTeamLevel === "number" && Number.isFinite(rawTeamLevel)
      ? rawTeamLevel
      : undefined;

  return {
    userId: userId || uniqueId,
    uniqueId: uniqueId || userId,
    nickname: nickname || uniqueId || userId,
    ...(profilePictureUrl ? { profilePictureUrl } : {}),
    ...(isModerator !== undefined ? { isModerator } : {}),
    ...(isSubscriber !== undefined ? { isSubscriber } : {}),
    ...(teamLevel !== undefined ? { teamLevel } : {}),
  };
}

function toFiniteNonNegative(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

async function defaultClientFactory(username: string): Promise<WebcastClientLike> {
  // Lazy dynamic import keeps offline builds/tests independent of optional SDK packages (DEC-010)
  const moduleName = "tiktok-live-connector";
  const mod = (await import(moduleName)) as Record<string, unknown>;
  const routeConfig = mod.RoomIdRouteConfig as
    | { skipFetchRoomIdFromEulerRoute?: boolean }
    | undefined;
  if (routeConfig) {
    // Enforce $0 / Rp0 default by disabling paid Euler Stream room-ID fallback
    routeConfig.skipFetchRoomIdFromEulerRoute = true;
  }
  const ConnectorCtor =
    (mod.WebcastPushConnection as (new (u: string) => WebcastClientLike) | undefined) ??
    (mod.TikTokLiveConnection as (new (u: string) => WebcastClientLike) | undefined);
  if (!ConnectorCtor) {
    throw new Error("tiktok-live-connector does not export a compatible connection class");
  }
  return new ConnectorCtor(username);
}

export class TikTokLiveAdapter implements EventSource {
  readonly mode = "tiktok-live" as const;

  private username: string;
  private readonly sessionId: string;
  private readonly giftCache?: GiftCacheStore;
  private readonly clientFactory: WebcastClientFactory;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxReconnectAttempts: number;
  private readonly randomFn: () => number;

  private status: ConnectionState = "idle";
  private readonly eventHandlers = new Set<(event: LiveEvent) => void>();
  private readonly statusHandlers = new Set<(status: RoomStatusPayload) => void>();

  private client: WebcastClientLike | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopped = false;
  private streamEnded = false;

  constructor(options: TikTokLiveAdapterOptions) {
    this.username = normalizeTikTokUsername(options.username);
    this.sessionId = options.sessionId;
    this.giftCache = options.giftCache;
    this.clientFactory = options.clientFactory ?? defaultClientFactory;
    this.baseBackoffMs = Math.max(20, options.baseBackoffMs ?? 1000);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? 30_000);
    this.maxReconnectAttempts = Math.max(0, options.maxReconnectAttempts ?? 10);
    this.randomFn = options.randomFn ?? Math.random;
  }

  getStatus(): ConnectionState {
    return this.status;
  }

  getUsername(): string {
    return this.username;
  }

  getReconnectAttempts(): number {
    return this.reconnectAttempts;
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

  async start(usernameOverride?: string): Promise<void> {
    if (usernameOverride !== undefined) {
      this.username = normalizeTikTokUsername(usernameOverride);
    }

    if (!this.username) {
      this.emitStatus("error", "TikTok username is required");
      return;
    }

    this.clearReconnectTimer();
    await this.teardownClient();

    this.stopped = false;
    this.streamEnded = false;
    this.reconnectAttempts = 0;

    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearReconnectTimer();
    await this.teardownClient();
    if (this.status !== "disconnected") {
      this.emitStatus("disconnected", "TikTokLiveAdapter stopped");
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.streamEnded) return;

    this.emitStatus(
      this.reconnectAttempts > 0 ? "reconnecting" : "connecting",
      `Connecting to @${this.username}`,
      this.reconnectAttempts > 0 ? this.reconnectAttempts : undefined,
    );

    try {
      const client = await this.clientFactory(this.username);
      if (this.stopped || this.streamEnded) {
        await Promise.resolve(client.disconnect()).catch(() => undefined);
        return;
      }

      this.client = client;
      this.bindClientListeners(client);
      await client.connect();

      this.reconnectAttempts = 0;
      this.emitStatus("connected", `Connected to @${this.username}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.teardownClient();

      if (message.includes("ERR_MODULE_NOT_FOUND") || message.includes("Cannot find package")) {
        this.emitStatus("error", "connector_unavailable: tiktok-live-connector not installed");
        return;
      }

      console.warn(`[tiktok-live] Connection error for @${this.username}: ${message}`);
      this.scheduleReconnect(message);
    }
  }

  private bindClientListeners(client: WebcastClientLike): void {
    const mapEvent = (rawName: string, type: LiveEventType) => {
      client.on(rawName, (raw: unknown) => {
        try {
          const normalized = this.normalizeEvent(type, raw);
          if (normalized) {
            this.emitEvent(normalized);
          }
        } catch (err) {
          console.warn(`[tiktok-live] Dropped malformed "${rawName}" packet:`, err);
        }
      });
    };

    mapEvent("chat", "chat");
    mapEvent("like", "like");
    mapEvent("follow", "follow");
    mapEvent("share", "share");
    mapEvent("gift", "gift");
    mapEvent("member", "join");
    mapEvent("join", "join");
    mapEvent("subscribe", "subscribe");
    mapEvent("subNotify", "subscribe");
    mapEvent("superFan", "team_member");
    mapEvent("roomUser", "viewer_count");

    client.on("streamEnd", () => {
      this.streamEnded = true;
      this.clearReconnectTimer();
      this.emitStatus("disconnected", "ended");
    });

    client.on("disconnected", () => {
      if (this.stopped || this.streamEnded) return;
      this.scheduleReconnect("disconnected");
    });

    client.on("error", (err: unknown) => {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === "object" && err !== null
            ? JSON.stringify(err)
            : String(err);
      console.warn(`[tiktok-live] Stream error: ${message}`);
    });
  }

  private normalizeEvent(type: LiveEventType, raw: unknown): LiveEvent | null {
    const obj = asObject(raw);
    const eventId =
      typeof obj.msgId === "string" && obj.msgId.trim().length > 0
        ? obj.msgId.trim()
        : typeof obj.eventId === "string" && obj.eventId.trim().length > 0
          ? obj.eventId.trim()
          : `tt-${crypto.randomUUID()}`;

    const user = extractUser(obj);
    let payload: Record<string, unknown> = {};

    if (type === "chat") {
      payload = { comment: String(obj.comment ?? "") };
    } else if (type === "like") {
      payload = {
        likeCount: toFiniteNonNegative(obj.likeCount, 1),
        totalLikeCount: toFiniteNonNegative(obj.totalLikeCount, 0),
      };
    } else if (type === "follow") {
      payload = { followCount: 1 };
    } else if (type === "share") {
      payload = { shareCount: 1 };
    } else if (type === "gift") {
      payload = this.normalizeGiftPayload(obj);
    } else if (type === "subscribe") {
      payload = {
        subMonth: toFiniteNonNegative(obj.subMonth ?? obj.months, 1),
      };
    } else if (type === "team_member") {
      payload = {
        level: toFiniteNonNegative(obj.level ?? obj.teamMemberLevel, 1),
      };
    } else if (type === "viewer_count") {
      payload = {
        viewerCount: toFiniteNonNegative(obj.viewerCount, 0),
      };
    }

    return {
      eventId,
      type,
      sessionId: this.sessionId,
      timestamp: new Date().toISOString(),
      source: "tiktok-live",
      user,
      payload,
    };
  }

  private normalizeGiftPayload(obj: Record<string, unknown>): Record<string, unknown> {
    const giftId = String(obj.giftId ?? obj.id ?? "").trim();
    const rawName = typeof obj.giftName === "string" ? obj.giftName.trim() : "";
    const rawDiamond = obj.diamondCount !== undefined ? Number(obj.diamondCount) : Number.NaN;
    const hasValidDiamond = Number.isFinite(rawDiamond) && rawDiamond >= 0;

    let giftName = rawName;
    let diamondCount = hasValidDiamond ? rawDiamond : 0;

    if (giftId && this.giftCache) {
      if (rawName && hasValidDiamond) {
        this.giftCache.upsertGiftCache({
          giftId,
          name: rawName,
          diamondCount,
        });
      } else {
        const cached = this.giftCache.getGiftCache(giftId);
        if (cached) {
          if (!giftName) giftName = cached.name;
          if (!hasValidDiamond) diamondCount = cached.diamondCount;
        }
      }
    }

    const repeatCount = Math.max(1, Math.floor(toFiniteNonNegative(obj.repeatCount, 1)));
    const repeatEnd = obj.repeatEnd !== false;
    const giftPictureUrl =
      typeof obj.giftPictureUrl === "string" && obj.giftPictureUrl.trim().length > 0
        ? obj.giftPictureUrl.trim()
        : undefined;

    return {
      giftId,
      giftName: giftName || "Gift",
      diamondCount,
      totalCoinCount: diamondCount * repeatCount,
      repeatCount,
      repeatEnd,
      ...(giftPictureUrl ? { giftPictureUrl } : {}),
    };
  }

  private scheduleReconnect(reason: string): void {
    if (this.stopped || this.streamEnded || this.reconnectTimer) return;

    this.reconnectAttempts += 1;
    if (this.reconnectAttempts > this.maxReconnectAttempts) {
      this.emitStatus("error", "max_reconnect_attempts_reached", this.reconnectAttempts);
      return;
    }

    const delayMs = calculateBackoffMs(
      this.reconnectAttempts,
      this.baseBackoffMs,
      this.maxBackoffMs,
      this.randomFn,
    );

    this.emitStatus(
      "reconnecting",
      `${reason}; retrying in ${delayMs}ms`,
      this.reconnectAttempts,
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async teardownClient(): Promise<void> {
    if (!this.client) return;
    const current = this.client;
    this.client = null;
    try {
      current.removeAllListeners?.();
    } catch {
      // Ignore cleanup errors
    }
    try {
      await current.disconnect();
    } catch {
      // Ignore disconnect errors during teardown
    }
  }

  private emitEvent(event: LiveEvent): void {
    for (const handler of this.eventHandlers) {
      handler(event);
    }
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
