import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import WebSocket from "ws";
import { ReplayAdapter } from "../src/connectors/replay.adapter.js";
import {
  TikTokLiveAdapter,
  calculateBackoffMs,
  normalizeTikTokUsername,
} from "../src/connectors/tiktok-live.adapter.js";
import { LocalHttpServer } from "../src/server/http-server.js";
import { WsHub } from "../src/server/ws-hub.js";
import { SqliteStore } from "../src/storage/sqlite.db.js";

class MockWebcastClient extends EventEmitter {
  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
}

describe("Connectors, SQLite persistence, WsHub replay & LocalHttpServer", () => {
  let store: SqliteStore;

  beforeEach(() => {
    store = new SqliteStore(":memory:");
    store.createSession("sess-int", "tiktok-live");
  });

  afterEach(() => {
    store.close();
  });

  it("normalizes usernames and computes bounded exponential backoff with jitter", () => {
    assert.equal(normalizeTikTokUsername("  @@wearetik_live "), "wearetik_live");
    assert.equal(calculateBackoffMs(1, 1000, 30_000, () => 0), 1000);
    assert.equal(calculateBackoffMs(2, 1000, 30_000, () => 1), 2500);
    assert.equal(calculateBackoffMs(20, 1000, 5000, () => 1), 5000);
  });

  it("normalizes mocked Webcast stream, caches gifts, reconnects, and stops on streamEnd", async () => {
    const clients: MockWebcastClient[] = [];
    const statuses: string[] = [];
    const adapter = new TikTokLiveAdapter({
      username: "@mock_creator",
      sessionId: "sess-int",
      giftCache: store,
      baseBackoffMs: 20,
      maxBackoffMs: 100,
      randomFn: () => 0,
      clientFactory: async () => {
        const c = new MockWebcastClient();
        clients.push(c);
        return c;
      },
    });

    adapter.onEvent((event) => {
      store.insertEvent(event);
    });
    adapter.onStatus((status) => {
      statuses.push(status.state);
    });

    await adapter.start();
    assert.equal(adapter.getStatus(), "connected");

    const c1 = clients[0];
    assert.ok(c1);
    c1.emit("chat", { msgId: "m1", user: { userId: "u1", uniqueId: "budi" }, comment: "hi" });
    c1.emit("like", { msgId: "m2", userId: "u1", uniqueId: "budi", likeCount: 5 });
    c1.emit("gift", {
      msgId: "m3",
      userId: "u2",
      uniqueId: "sari",
      giftId: "5655",
      giftName: "Rose",
      diamondCount: 1,
      repeatCount: 3,
      repeatEnd: true,
    });
    c1.emit("gift", {
      msgId: "m4",
      userId: "u2",
      uniqueId: "sari",
      giftId: "5655",
      repeatCount: 2,
      repeatEnd: true,
    });

    assert.equal(store.getGiftCache("5655")?.name, "Rose");
    assert.equal(store.listGiftCache().length, 1);
    const summary = store.getSessionSummary("sess-int");
    assert.equal(summary?.counters.events, 4);
    assert.equal(summary?.counters.diamonds, 5);

    c1.emit("disconnected");
    assert.equal(adapter.getStatus(), "reconnecting");
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(clients.length, 2);
    assert.equal(adapter.getStatus(), "connected");

    clients[1]?.emit("streamEnd");
    assert.equal(adapter.getStatus(), "disconnected");
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(clients.length, 2);

    await adapter.stop();
  });

  it("replays fixtures/sample-stream.jsonl offline via ReplayAdapter", async () => {
    const received: string[] = [];
    const adapter = new ReplayAdapter({
      filePath: path.resolve("fixtures/sample-stream.jsonl"),
      sessionId: "sess-replay",
      intervalMs: 0,
    });
    adapter.onEvent((event) => received.push(event.type));
    await adapter.start();
    await new Promise((r) => setTimeout(r, 80));
    await adapter.stop();
    assert.equal(received.length, 8);
    assert.ok(received.includes("gift"));
    assert.ok(received.includes("chat"));
  });

  it("serves local overlays, session/connector routes, blocks traversal, and replays WS snapshots", async () => {
    const port = 3499;
    let wsHub: WsHub | null = null;
    const server = new LocalHttpServer({
      host: "127.0.0.1",
      port,
      sessionId: "sess-int",
      sourceMode: "replay",
      publicDir: path.resolve("public"),
      startedAtMs: Date.now(),
      getConnectionState: () => "connected",
      getWsClientCount: () => wsHub?.getClientCount() ?? 0,
      onSimulateEvent: () => {},
      getSessionSummary: () => store.getSessionSummary("sess-int"),
      onConnectorStart: async (username) => ({
        started: Boolean(username),
        username,
        status: "connected",
      }),
      onConnectorStop: async () => ({
        stopped: true,
        status: "disconnected",
      }),
    });
    wsHub = new WsHub(server.server, "sess-int");
    await server.listen();

    try {
      for (const file of ["alerts.html", "goals.html", "counters.html", "widgets.html"]) {
        const res = await fetch(`http://127.0.0.1:${port}/overlays/${file}`);
        assert.equal(res.status, 200);
      }

      const trav1 = await fetch(`http://127.0.0.1:${port}/overlays/../package.json`);
      const trav2 = await fetch(`http://127.0.0.1:${port}/overlays/%2e%2e/package.json`);
      assert.ok(trav1.status === 403 || trav1.status === 404);
      assert.ok(trav2.status === 403 || trav2.status === 404);

      assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/session`)).status, 200);
      assert.equal(
        (
          await fetch(`http://127.0.0.1:${port}/api/connector/start`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "@tester" }),
          })
        ).status,
        200,
      );
      assert.equal(
        (await fetch(`http://127.0.0.1:${port}/api/connector/stop`, { method: "POST" })).status,
        200,
      );

      wsHub.broadcastGoalUpdate("g1", { current: 50, target: 100 });
      wsHub.broadcastCounterUpdate("c1", { label: "Wins", value: 3 });
      wsHub.broadcastWidgetState("w1", { title: "Live", value: "OK", visible: true });

      const replayed: string[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.on("message", (data) => {
        const msg = JSON.parse(data.toString()) as { type: string };
        replayed.push(msg.type);
      });
      await new Promise<void>((res, rej) => {
        ws.once("open", () => res());
        ws.once("error", rej);
      });
      await new Promise((r) => setTimeout(r, 120));
      ws.close();

      assert.ok(replayed.includes("snapshot"));
      assert.ok(replayed.includes("overlay:goal_update"));
      assert.ok(replayed.includes("overlay:counter_update"));
      assert.ok(replayed.includes("overlay:widget_state"));
    } finally {
      await wsHub.close();
      await server.close();
    }
  });
});
