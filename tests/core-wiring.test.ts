import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config/load-config.js";
import type { LiveEvent } from "../src/connectors/event-source.js";
import { TikTokLiveAdapter } from "../src/connectors/tiktok-live.adapter.js";
import { createDaemon } from "../src/index.js";

class MockWebcastClient extends EventEmitter {
  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
}

describe("Core Runtime Wiring & Full TikTok Event Parity (Issue #12)", () => {
  it("normalizes avatar/roles/subscribe/team_member/viewer_count events", async () => {
    const client = new MockWebcastClient();
    const events: LiveEvent[] = [];

    const adapter = new TikTokLiveAdapter({
      username: "@creator",
      sessionId: "sess-12",
      clientFactory: () => client,
    });
    adapter.onEvent((e) => events.push(e));
    await adapter.start();

    client.emit("chat", {
      msgId: "c1",
      user: {
        userId: "u1",
        uniqueId: "arfan",
        nickname: "Arfan",
        profilePictureUrl: "https://example.invalid/avatar.png",
        isModerator: true,
        isSubscriber: true,
        teamMemberLevel: 5,
      },
      comment: "halo",
    });
    client.emit("subscribe", { msgId: "s1", userId: "u1", uniqueId: "arfan", subMonth: 3 });
    client.emit("superFan", { msgId: "t1", userId: "u1", uniqueId: "arfan", level: 7 });
    client.emit("roomUser", { msgId: "v1", viewerCount: 42 });

    await adapter.stop();

    assert.equal(events.length, 4);
    assert.equal(events[0]?.user?.profilePictureUrl, "https://example.invalid/avatar.png");
    assert.equal(events[0]?.user?.isModerator, true);
    assert.equal(events[0]?.user?.isSubscriber, true);
    assert.equal(events[0]?.user?.teamLevel, 5);
    assert.equal(events[1]?.type, "subscribe");
    assert.equal(events[1]?.payload.subMonth, 3);
    assert.equal(events[2]?.type, "team_member");
    assert.equal(events[2]?.payload.level, 7);
    assert.equal(events[3]?.type, "viewer_count");
    assert.equal(events[3]?.payload.viewerCount, 42);
  });

  it("wires RuleEngine, ActionQueue, points, songs, presets, and queue routes in createDaemon()", async () => {
    const baseCfg = loadConfig([]);
    const port = 3899;
    const daemon = createDaemon({
      ...baseCfg,
      server: { host: "127.0.0.1", port, allowNonLocal: false },
      storage: { dbPath: ":memory:" },
      source: { ...baseCfg.source, mode: "replay", replayIntervalMs: 0 },
    });

    await daemon.start();
    try {
      const simRes = await fetch(`http://127.0.0.1:${port}/api/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: "wired-gift-1",
          type: "gift",
          user: { userId: "u42", uniqueId: "wired_user", nickname: "Wired" },
          payload: {
            giftId: "5655",
            giftName: "Rose",
            diamondCount: 5,
            repeatCount: 2,
            repeatEnd: true,
          },
        }),
      });
      assert.equal(simRes.status, 202);
      await daemon.actionQueue.drain();

      const sessionRes = await fetch(`http://127.0.0.1:${port}/api/session`);
      assert.equal(sessionRes.status, 200);
      const sessionJson = (await sessionRes.json()) as { counters: { diamonds: number } };
      assert.ok(sessionJson.counters.diamonds >= 10);

      const pointsRes = await fetch(`http://127.0.0.1:${port}/api/points/wired_user`);
      assert.equal(pointsRes.status, 200);
      const pointsJson = (await pointsRes.json()) as { points: number };
      assert.equal(pointsJson.points, 20);

      const queueRes = await fetch(`http://127.0.0.1:${port}/api/queue`);
      assert.equal(queueRes.status, 200);
      const pauseRes = await fetch(`http://127.0.0.1:${port}/api/queue/pause`, { method: "POST" });
      assert.equal(pauseRes.status, 200);
      const resumeRes = await fetch(`http://127.0.0.1:${port}/api/queue/resume`, { method: "POST" });
      assert.equal(resumeRes.status, 200);

      const songsRes = await fetch(`http://127.0.0.1:${port}/api/songs`);
      assert.equal(songsRes.status, 200);
    } finally {
      await daemon.stop();
    }
  });
});
