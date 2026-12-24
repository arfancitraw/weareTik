import crypto from "node:crypto";
import path from "node:path";
import { loadConfig } from "./config/load-config.js";
import type { EventSource } from "./connectors/event-source.js";
import { ReplayAdapter } from "./connectors/replay.adapter.js";
import { TikTokLiveAdapter } from "./connectors/tiktok-live.adapter.js";
import { EventBus } from "./engine/event-bus.js";
import { LocalHttpServer } from "./server/http-server.js";
import { WsHub } from "./server/ws-hub.js";
import { SqliteStore } from "./storage/sqlite.db.js";

function createAdapter(
  mode: "replay" | "mock" | "tiktok-live",
  sessionId: string,
  replayFile: string,
  replayIntervalMs: number,
  tiktokUsername: string,
): EventSource {
  if (mode === "tiktok-live") {
    return new TikTokLiveAdapter({ username: tiktokUsername, sessionId });
  }
  return new ReplayAdapter({
    filePath: replayFile,
    sessionId,
    intervalMs: replayIntervalMs,
  });
}

async function main(): Promise<void> {
  const startedAtMs = Date.now();
  const config = loadConfig();
  const sessionId = `sess-${crypto.randomUUID()}`;

  const store = new SqliteStore(config.storage.dbPath);
  store.createSession(sessionId, config.source.mode, {
    configPath: config.configPath,
    host: config.server.host,
    port: config.server.port,
  });

  const eventBus = new EventBus();
  const publicDir = path.resolve("public");

  let wsHub: WsHub | null = null;
  const httpServer = new LocalHttpServer({
    host: config.server.host,
    port: config.server.port,
    sessionId,
    sourceMode: config.source.mode,
    publicDir,
    startedAtMs,
    getConnectionState: () => wsHub?.getConnectionState() ?? "idle",
    getWsClientCount: () => wsHub?.getClientCount() ?? 0,
    onSimulateEvent: (event) => {
      eventBus.emitEvent(event);
    },
  });

  wsHub = new WsHub(httpServer.server, sessionId);

  const unsubscribeEventDb = eventBus.onEvent((event) => {
    store.insertEvent(event);
  });
  const unsubscribeEventWs = eventBus.onEvent((event) => {
    wsHub?.broadcastEvent(event);
  });
  const unsubscribeStatusWs = eventBus.onStatus((status) => {
    wsHub?.broadcastStatus(status);
  });

  const adapter = createAdapter(
    config.source.mode,
    sessionId,
    config.source.replayFile,
    config.source.replayIntervalMs,
    config.source.tiktokUsername,
  );
  const unsubscribeAdapterEvent = adapter.onEvent((event) => {
    eventBus.emitEvent(event);
  });
  const unsubscribeAdapterStatus = adapter.onStatus((status) => {
    eventBus.emitStatus(status);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[weareTik] Received ${signal}, shutting down cleanly...`);

    await adapter.stop();
    unsubscribeAdapterEvent();
    unsubscribeAdapterStatus();
    unsubscribeEventDb();
    unsubscribeEventWs();
    unsubscribeStatusWs();
    eventBus.clear();

    if (wsHub) {
      await wsHub.close();
    }
    await httpServer.close();

    store.endSession(sessionId);
    store.close();
    console.log("[weareTik] Shutdown complete.");
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await httpServer.listen();
  const baseUrl = `http://${config.server.host}:${config.server.port}`;
  console.log(`[weareTik] Session ${sessionId} started`);
  console.log(`[weareTik] Config: ${config.configPath}`);
  console.log(`[weareTik] SQLite: ${config.storage.dbPath}`);
  console.log(`[weareTik] Health: ${baseUrl}/health`);
  console.log(`[weareTik] Simulate: POST ${baseUrl}/api/simulate`);
  console.log(`[weareTik] Overlays: ${baseUrl}/overlays/alerts.html | ${baseUrl}/overlays/goals.html`);
  console.log(`[weareTik] WebSocket: ws://${config.server.host}:${config.server.port}/ws`);

  await adapter.start();
}

main().catch((err) => {
  console.error("[weareTik] Fatal startup error:", err);
  process.exit(1);
});
