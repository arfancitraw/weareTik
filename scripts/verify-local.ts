import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { OverlayActionHandler } from "../src/actions/overlay.action.js";
import { loadConfig } from "../src/config/load-config.js";
import type { LiveEvent } from "../src/connectors/event-source.js";
import { ActionQueue } from "../src/engine/action-queue.js";
import { EventBus } from "../src/engine/event-bus.js";
import { RuleEngine } from "../src/engine/rule-engine.js";
import { LocalHttpServer } from "../src/server/http-server.js";
import { WsHub } from "../src/server/ws-hub.js";
import { SqliteStore } from "../src/storage/sqlite.db.js";

async function runSoakAndAudit(): Promise<void> {
  const cfg = loadConfig([]);
  assert.equal(cfg.server.host, "127.0.0.1", "Default host must be 127.0.0.1");

  const sessionId = "sess-soak-verify";
  const port = 3599;
  const store = new SqliteStore(":memory:");
  store.createSession(sessionId, "replay");

  const bus = new EventBus();
  const ruleEngine = new RuleEngine({
    cooldownStore: store,
    rules: [
      {
        id: "gift-alert",
        name: "Gift Alert",
        enabled: true,
        trigger: { type: "gift", minDiamonds: 1 },
        actions: [{ actionType: "alert_show", priority: "high" }],
      },
      {
        id: "like-goal",
        name: "Like Goal",
        enabled: true,
        trigger: { type: "like", minLikes: 1 },
        actions: [{ actionType: "goal_update", priority: "normal" }],
      },
    ],
  });

  let wsHub: WsHub | null = null;
  const httpServer = new LocalHttpServer({
    host: "127.0.0.1",
    port,
    sessionId,
    sourceMode: "replay",
    publicDir: path.resolve("public"),
    startedAtMs: Date.now(),
    getConnectionState: () => wsHub?.getConnectionState() ?? "idle",
    getWsClientCount: () => wsHub?.getClientCount() ?? 0,
    onSimulateEvent: (event) => bus.emitEvent(event),
    getSessionSummary: () => store.getSessionSummary(sessionId),
  });
  wsHub = new WsHub(httpServer.server, sessionId);
  const overlayAction = new OverlayActionHandler(wsHub);

  const actionQueue = new ActionQueue({
    maxSize: 1000,
    handler: async (job) => {
      overlayAction.handle(job);
    },
  });

  const unsubEvent = bus.onEvent((event) => {
    store.insertEvent(event);
    const result = ruleEngine.evaluate(event);
    for (const job of result.jobs) {
      actionQueue.enqueue(job);
    }
    wsHub?.broadcastEvent(event);
  });

  await httpServer.listen();

  const receivedClient1: string[] = [];
  const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws1.on("message", (d) => receivedClient1.push(JSON.parse(d.toString()).type));
  await new Promise<void>((res, rej) => {
    ws1.once("open", () => res());
    ws1.once("error", rej);
  });

  const heapBeforeMb = process.memoryUsage().heapUsed / (1024 * 1024);

  // Ingest 500 events (including duplicate eventIds & gift streaks)
  const totalSubmitted = 500;
  let uniqueExpected = 0;
  for (let i = 0; i < totalSubmitted; i += 1) {
    const isDuplicate = i > 0 && i % 25 === 0;
    const eventId = isDuplicate ? `soak-${i - 1}` : `soak-${i}`;
    if (!isDuplicate) uniqueExpected += 1;

    const event: LiveEvent =
      i % 5 === 0
        ? {
            eventId,
            type: "gift",
            sessionId,
            timestamp: new Date().toISOString(),
            source: "replay",
            user: { userId: `u${i % 10}`, uniqueId: `user${i % 10}`, nickname: `User ${i % 10}` },
            payload: { giftId: "5655", giftName: "Rose", diamondCount: 2, repeatCount: 1, repeatEnd: i % 10 === 0 },
          }
        : i % 3 === 0
          ? {
              eventId,
              type: "like",
              sessionId,
              timestamp: new Date().toISOString(),
              source: "replay",
              user: { userId: `u${i % 10}`, uniqueId: `user${i % 10}`, nickname: `User ${i % 10}` },
              payload: { likeCount: 2 },
            }
          : {
              eventId,
              type: "chat",
              sessionId,
              timestamp: new Date().toISOString(),
              source: "replay",
              user: { userId: `u${i % 10}`, uniqueId: `user${i % 10}`, nickname: `User ${i % 10}` },
              payload: { comment: `msg ${i}` },
            };

    bus.emitEvent(event);
  }

  wsHub.broadcastCounterUpdate("soak_counter", { label: "Events", value: uniqueExpected });
  wsHub.broadcastWidgetState("soak_widget", { title: "Soak", value: "OK", visible: true });

  await actionQueue.drain();
  await new Promise((r) => setTimeout(r, 100));

  // Reconnect second WS client to verify snapshot replay
  const replayedClient2: string[] = [];
  const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws2.on("message", (d) => replayedClient2.push(JSON.parse(d.toString()).type));
  await new Promise<void>((res, rej) => {
    ws2.once("open", () => res());
    ws2.once("error", rej);
  });
  await new Promise((r) => setTimeout(r, 100));

  const heapAfterMb = process.memoryUsage().heapUsed / (1024 * 1024);
  const heapDeltaMb = Number((heapAfterMb - heapBeforeMb).toFixed(2));
  const stats = actionQueue.getStats();
  const dbCount = store.countEventsForSession(sessionId);

  assert.equal(stats.pending, 0, "No pending ActionQueue jobs should remain");
  assert.equal(stats.inFlight, false, "No in-flight ActionQueue job should remain");
  assert.equal(stats.dropped, 0, "Zero ActionQueue drops expected");
  assert.equal(stats.failed, 0, "Zero ActionQueue failures expected");
  assert.equal(dbCount, uniqueExpected, "SQLite must persist exact deduplicated event count");
  assert.ok(receivedClient1.length >= totalSubmitted, "WS client 1 should receive all events");
  assert.ok(replayedClient2.includes("snapshot"));
  assert.ok(replayedClient2.includes("overlay:goal_update"));
  assert.ok(replayedClient2.includes("overlay:counter_update"));
  assert.ok(replayedClient2.includes("overlay:widget_state"));

  // Static self-containment & security check over HTTP
  const overlays = [
    "alerts.html",
    "goals.html",
    "counters.html",
    "widgets.html",
    "last-events.html",
    "subathon-timer.html",
  ];
  for (const file of overlays) {
    const res = await fetch(`http://127.0.0.1:${port}/overlays/${file}`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.equal(/https?:\/\//i.test(html), false, `External URL found in ${file}`);
  }
  for (const dashPath of ["/dashboard", "/dashboard/dashboard.css", "/dashboard/dashboard.js"]) {
    const res = await fetch(`http://127.0.0.1:${port}${dashPath}`);
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.equal(/https?:\/\//i.test(text), false, `External URL found in ${dashPath}`);
  }
  const trav = await fetch(`http://127.0.0.1:${port}/overlays/%2e%2e/package.json`);
  assert.ok(trav.status === 403 || trav.status === 404);

  // Check zero forbidden files under public/
  const publicDir = path.resolve("public");
  for (const entry of fs.readdirSync(publicDir, { recursive: true })) {
    const name = String(entry);
    assert.equal(/\.(sqlite|db|env|pem|key)$/i.test(name), false, `Forbidden asset: ${name}`);
  }

  ws1.close();
  ws2.close();
  unsubEvent();
  await wsHub.close();
  await httpServer.close();
  store.endSession(sessionId);
  store.close();

  console.log(
    JSON.stringify(
      {
        status: "PASS",
        hostBinding: cfg.server.host,
        totalSubmitted,
        uniquePersisted: dbCount,
        queueStats: stats,
        wsClient1Frames: receivedClient1.length,
        wsClient2Replayed: replayedClient2,
        heapDeltaMb,
        overlaysChecked: overlays.length,
      },
      null,
      2,
    ),
  );
}

runSoakAndAudit().catch((err) => {
  console.error("[verify-local] FAILED:", err);
  process.exit(1);
});
