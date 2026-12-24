import type { Server as HttpServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type {
  ConnectionState,
  LiveEvent,
  RoomStatusPayload,
} from "../connectors/event-source.js";

export interface WsEnvelope<T = unknown> {
  type:
    | "event"
    | "room_status"
    | "snapshot"
    | "overlay:alert"
    | "overlay:goal_update"
    | "overlay:counter_update"
    | "overlay:widget_state"
    | "bridge:stream_deck";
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
  private readonly goalSnapshots = new Map<string, Record<string, unknown>>();
  private readonly counterSnapshots = new Map<string, Record<string, unknown>>();
  private readonly widgetSnapshots = new Map<string, Record<string, unknown>>();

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
      this.replayOverlaySnapshots(socket);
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

  broadcastAlert(data: Record<string, unknown>): void {
    this.broadcast({
      type: "overlay:alert",
      timestamp: new Date().toISOString(),
      data,
    });
  }

  broadcastGoalUpdate(goalId: string, data: Record<string, unknown>): void {
    const payload = { ...data, goalId };
    this.goalSnapshots.set(goalId, payload);
    this.broadcast({
      type: "overlay:goal_update",
      timestamp: new Date().toISOString(),
      data: payload,
    });
  }

  broadcastCounterUpdate(counterId: string, data: Record<string, unknown>): void {
    const payload = { ...data, counterId };
    this.counterSnapshots.set(counterId, payload);
    this.broadcast({
      type: "overlay:counter_update",
      timestamp: new Date().toISOString(),
      data: payload,
    });
  }

  broadcastWidgetState(widgetId: string, data: Record<string, unknown>): void {
    const payload = { ...data, widgetId };
    this.widgetSnapshots.set(widgetId, payload);
    this.broadcast({
      type: "overlay:widget_state",
      timestamp: new Date().toISOString(),
      data: payload,
    });
  }

  broadcastPresetChanged(
    presetName: string,
    overlaySnapshot: {
      goals?: Record<string, Record<string, unknown>>;
      counters?: Record<string, Record<string, unknown>>;
      widgets?: Record<string, Record<string, unknown>>;
    } | undefined,
    policy: "preserve" | "restore" | "reset",
  ): void {
    if (policy === "reset") {
      this.goalSnapshots.clear();
      this.counterSnapshots.clear();
      this.widgetSnapshots.clear();
    } else if (policy === "restore" && overlaySnapshot) {
      if (overlaySnapshot.goals) {
        this.goalSnapshots.clear();
        for (const [id, data] of Object.entries(overlaySnapshot.goals)) {
          this.broadcastGoalUpdate(id, data);
        }
      }
      if (overlaySnapshot.counters) {
        this.counterSnapshots.clear();
        for (const [id, data] of Object.entries(overlaySnapshot.counters)) {
          this.broadcastCounterUpdate(id, data);
        }
      }
      if (overlaySnapshot.widgets) {
        this.widgetSnapshots.clear();
        for (const [id, data] of Object.entries(overlaySnapshot.widgets)) {
          this.broadcastWidgetState(id, data);
        }
      }
    }

    this.broadcastWidgetState("_preset", {
      title: "Active Preset",
      value: presetName,
      status: policy,
      visible: true,
    });
  }

  broadcastBridgeEvent(
    channel: "bridge:stream_deck",
    data: Record<string, unknown>,
  ): void {
    this.broadcast({
      type: channel,
      timestamp: new Date().toISOString(),
      data,
    });
  }

  private replayOverlaySnapshots(socket: WebSocket): void {
    const now = new Date().toISOString();
    for (const data of this.goalSnapshots.values()) {
      this.sendToClient(socket, {
        type: "overlay:goal_update",
        timestamp: now,
        data,
      });
    }
    for (const data of this.counterSnapshots.values()) {
      this.sendToClient(socket, {
        type: "overlay:counter_update",
        timestamp: now,
        data,
      });
    }
    for (const data of this.widgetSnapshots.values()) {
      this.sendToClient(socket, {
        type: "overlay:widget_state",
        timestamp: now,
        data,
      });
    }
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
