import { WebSocket, WebSocketServer } from "ws";
import type { LiveEvent } from "../connectors/event-source.js";
import type { ActionJob } from "../engine/rule-engine.js";

export interface TikFinityEnvelope {
  event: string;
  data: Record<string, unknown>;
}

export interface TikFinityCompatWsOptions {
  enabled?: boolean;
  host?: string;
  port?: number;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function toTikFinityEvent(event: LiveEvent): TikFinityEnvelope | null {
  if (event.type === "room_status") {
    return null;
  }

  const user = event.user;
  const p = event.payload;

  const baseUser: Record<string, unknown> = user
    ? {
        userId: user.userId,
        username: user.uniqueId,
        uniqueId: user.uniqueId,
        nickname: user.nickname,
        profilePictureUrl: user.profilePictureUrl ?? "",
        isModerator: user.isModerator ?? false,
        isSubscriber: user.isSubscriber ?? false,
        ...(user.teamLevel !== undefined ? { teamMemberLevel: user.teamLevel } : {}),
      }
    : {};

  switch (event.type) {
    case "chat":
      return {
        event: "chat",
        data: {
          ...baseUser,
          comment: String(p.comment ?? ""),
        },
      };

    case "gift": {
      const diamondCount = Number(p.diamondCount ?? 0);
      const repeatCount = Number(p.repeatCount ?? 1);
      const numericGiftId = Number(p.giftId);
      const totalCoinCount =
        typeof p.totalCoinCount === "number"
          ? p.totalCoinCount
          : diamondCount * repeatCount;
      return {
        event: "gift",
        data: {
          ...baseUser,
          giftId: Number.isFinite(numericGiftId) ? numericGiftId : p.giftId ?? 0,
          giftName: String(p.giftName ?? "Gift"),
          giftCount: 1,
          repeatCount,
          repeatEnd: p.repeatEnd !== false,
          diamondCount,
          totalCoinCount,
          giftPictureUrl: typeof p.giftPictureUrl === "string" ? p.giftPictureUrl : "",
        },
      };
    }

    case "like":
      return {
        event: "like",
        data: {
          ...baseUser,
          likeCount: Number(p.likeCount ?? 1),
          totalLikeCount: Number(p.totalLikeCount ?? 0),
        },
      };

    case "follow":
      return {
        event: "follow",
        data: { ...baseUser },
      };

    case "share":
      return {
        event: "share",
        data: { ...baseUser },
      };

    case "join":
      return {
        event: "member",
        data: { ...baseUser },
      };

    case "subscribe":
      return {
        event: "subscribe",
        data: {
          ...baseUser,
          subMonth: Number(p.subMonth ?? 1),
        },
      };

    case "team_member":
      return {
        event: "superFan",
        data: {
          ...baseUser,
          level: Number(p.level ?? 1),
        },
      };

    case "viewer_count":
      return {
        event: "roomUser",
        data: {
          viewerCount: Number(p.viewerCount ?? 0),
        },
      };

    default:
      return null;
  }
}

export function interpolateTikFinityPlaceholders(
  input: string,
  job: ActionJob,
): string {
  const userObj =
    typeof job.payload.user === "object" && job.payload.user !== null
      ? (job.payload.user as Record<string, unknown>)
      : {};
  const eventPayload =
    typeof job.payload.eventPayload === "object" &&
    job.payload.eventPayload !== null
      ? (job.payload.eventPayload as Record<string, unknown>)
      : job.payload;

  const diamonds = Number(eventPayload.diamondCount ?? 0);
  const repeat = Number(eventPayload.repeatCount ?? 1);
  const coins =
    typeof eventPayload.totalCoinCount === "number"
      ? eventPayload.totalCoinCount
      : Number.isFinite(diamonds) && Number.isFinite(repeat)
        ? diamonds * repeat
        : 0;

  const replacements: Record<string, string> = {
    "%userId%": String(userObj.userId ?? job.userId ?? ""),
    "%username%": String(userObj.uniqueId ?? userObj.username ?? ""),
    "%nickname%": String(userObj.nickname ?? userObj.uniqueId ?? ""),
    "%profilePictureUrl%": String(userObj.profilePictureUrl ?? ""),
    "%giftId%": String(eventPayload.giftId ?? ""),
    "%giftName%": String(eventPayload.giftName ?? ""),
    "%coins%": String(coins),
    "%repeatCount%": String(eventPayload.repeatCount ?? 1),
    "%comment%": String(eventPayload.comment ?? ""),
    "%commandParams%": String(eventPayload.comment ?? ""),
    "%likeCount%": String(eventPayload.likeCount ?? 0),
  };

  let output = input;
  for (const [token, value] of Object.entries(replacements)) {
    output = output.replaceAll(token, value);
  }
  return output;
}

export class TikFinityCompatWsServer {
  private readonly enabled: boolean;
  private readonly host: string;
  private readonly port: number;
  private wss: WebSocketServer | null = null;

  constructor(options: TikFinityCompatWsOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.host = (options.host ?? "127.0.0.1").trim();
    this.port = options.port ?? 21213;

    if (this.enabled && !LOOPBACK_HOSTS.has(this.host)) {
      throw new Error(
        `TikFinityCompatWsServer must bind to a loopback host, got "${this.host}"`,
      );
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getPort(): number {
    return this.port;
  }

  getClientCount(): number {
    return this.wss?.clients.size ?? 0;
  }

  async start(): Promise<void> {
    if (!this.enabled || this.wss) return;
    await new Promise<void>((resolve, reject) => {
      const server = new WebSocketServer({ host: this.host, port: this.port });
      server.once("error", reject);
      server.once("listening", () => {
        server.off("error", reject);
        this.wss = server;
        resolve();
      });
    });
  }

  broadcastLiveEvent(event: LiveEvent): boolean {
    if (!this.enabled || !this.wss) return false;
    const envelope = toTikFinityEvent(event);
    if (!envelope) return false;

    const serialized = JSON.stringify(envelope);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
    return true;
  }

  async close(): Promise<void> {
    if (!this.wss) return;
    const current = this.wss;
    this.wss = null;
    for (const client of current.clients) {
      client.close(1001, "Server shutting down");
      client.terminate();
    }
    await new Promise<void>((resolve) => {
      current.close(() => resolve());
    });
  }
}
