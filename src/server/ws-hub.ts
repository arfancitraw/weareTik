import type { Server as HttpServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type {
  ConnectionState,
  LiveEvent,
  RoomStatusPayload,
} from "../connectors/event-source.js";

export interface WsEnvelope<T = unknown> {
  type: "event" | "room_status" | "snapshot";
  timestamp: string;
  data: T;
}

export interface SessionSnapshot {
  sessionId: string;
  connectionState: ConnectionState;
  totals: {
    events: number;
    likes: number;
    follows: number;
    diamonds: number;
  };
}

interface TrackedWebSocket extends WebSocket {
  isAlive?: boolean;
}

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly snapshot: SessionSnapshot;

  constructor(httpServer: HttpServer, sessionId: string) {
    this.snapshot = {
      sessionId,
      connectionState: "idle",
      totals: {
        events: 0,
        likes: 0,
        follows: 0,
        diamonds: 0,
      },
    };

    this.wss = new WebSocketServer({ server: httpServer, path: "/ws" });
    this.wss.on("connection", (rawSocket) => {
      const socket = rawSocket as TrackedWebSocket;
      socket.isAlive = true;
      socket.on("pong", () => {
        socket.isAlive = true;
      });
      this.sendToClient(socket, {
        type: "snapshot",
        timestamp: new Date().toISOString(),
        data: this.snapshot,
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.wss.clients) {
        const socket = client as TrackedWebSocket;
        if (socket.isAlive === false) {
          socket.terminate();
          continue;
        }
        socket.isAlive = false;
        if (socket.readyState === WebSocket.OPEN) {
          socket.ping();
        }
      }
    }, 30_000);
    this.heartbeatTimer.unref();
  }

  getClientCount(): number {
    return this.wss.clients.size;
  }

  getConnectionState(): ConnectionState {
    return this.snapshot.connectionState;
  }

  broadcastEvent(event: LiveEvent): void {
    this.updateTotals(event);
    this.broadcast({
      type: "event",
      timestamp: new Date().toISOString(),
      data: event,
    });
  }

  broadcastStatus(status: RoomStatusPayload): void {
    this.snapshot.connectionState = status.state;
    this.broadcast({
      type: "room_status",
      timestamp: new Date().toISOString(),
      data: status,
    });
  }

  private updateTotals(event: LiveEvent): void {
    this.snapshot.totals.events += 1;
    const payload = event.payload;
    if (event.type === "like") {
      const count = Number(payload.likeCount ?? 1);
      if (Number.isFinite(count) && count > 0) {
        this.snapshot.totals.likes += count;
      }
    } else if (event.type === "follow") {
      const count = Number(payload.followCount ?? 1);
      if (Number.isFinite(count) && count > 0) {
        this.snapshot.totals.follows += count;
      }
    } else if (event.type === "gift") {
      const diamondCount = Number(payload.diamondCount ?? 0);
      const repeatCount = Number(payload.repeatCount ?? 1);
      const repeatEnd = payload.repeatEnd !== false;
      if (
        repeatEnd &&
        Number.isFinite(diamondCount) &&
        Number.isFinite(repeatCount) &&
        diamondCount > 0 &&
        repeatCount > 0
      ) {
        this.snapshot.totals.diamonds += diamondCount * repeatCount;
      }
    }
  }

  private broadcast(message: WsEnvelope): void {
    const serialized = JSON.stringify(message);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  private sendToClient(client: WebSocket, message: WsEnvelope): void {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(message));
    }
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const client of this.wss.clients) {
      client.close(1001, "Server shutting down");
      client.terminate();
    }
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
