import assert from "node:assert/strict";
import { describe, it } from "node:test";
import WebSocket from "ws";
import { loadConfig } from "../src/config/load-config.js";
import { createDaemon } from "../src/index.js";

describe("Full Wired Daemon End-to-End Parity (Issue #16)", () => {
  it("flows simulate -> RuleEngine -> ActionQueue -> WsHub + TikFinityCompatWs + Dashboard + Points", async () => {
    const baseCfg = loadConfig([]);
    const httpPort = 4198;
    const compatPort = 21298;

    const daemon = createDaemon({
      ...baseCfg,
      server: { host: "127.0.0.1", port: httpPort, allowNonLocal: false },
      storage: { dbPath: ":memory:" },
      source: { ...baseCfg.source, mode: "replay", replayIntervalMs: 0 },
      features: { ...baseCfg.features, tikfinityCompatEnabled: true },
      integrations: {
        ...baseCfg.integrations,
        tikfinityCompat: { host: "127.0.0.1", port: compatPort },
      },
    });

    await daemon.start();
    try {
      const wsHubFrames: Array<{ type: string }> = [];
      const wsHubClient = new WebSocket(`ws://127.0.0.1:${httpPort}/ws`);
      wsHubClient.on("message", (d) => wsHubFrames.push(JSON.parse(d.toString())));

      const compatFrames: Array<{ event: string; data: Record<string, unknown> }> = [];
      const compatClient = new WebSocket(`ws://127.0.0.1:${compatPort}/`);
      compatClient.on("message", (d) => compatFrames.push(JSON.parse(d.toString())));

      await Promise.all([
        new Promise<void>((res, rej) => {
          wsHubClient.once("open", () => res());
          wsHubClient.once("error", rej);
        }),
        new Promise<void>((res, rej) => {
          compatClient.once("open", () => res());
          compatClient.once("error", rej);
        }),
      ]);

      const simRes = await fetch(`http://127.0.0.1:${httpPort}/api/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: "e2e-gift-1",
          type: "gift",
          user: { userId: "u77", uniqueId: "e2e_fan", nickname: "E2E Fan" },
          payload: {
            giftId: "5655",
            giftName: "Rose",
            diamondCount: 3,
            repeatCount: 2,
            repeatEnd: true,
          },
        }),
      });
      assert.equal(simRes.status, 202);

      await daemon.actionQueue.drain();
      await new Promise((r) => setTimeout(r, 80));

      wsHubClient.close();
      compatClient.close();

      assert.ok(wsHubFrames.some((f) => f.type === "event"));
      assert.ok(wsHubFrames.some((f) => f.type === "overlay:alert"));
      assert.ok(
        compatFrames.some(
          (f) => f.event === "gift" && f.data.username === "e2e_fan" && f.data.totalCoinCount === 6,
        ),
      );

      const dashRes = await fetch(`http://127.0.0.1:${httpPort}/dashboard`);
      assert.equal(dashRes.status, 200);

      const assetsRes = await fetch(`http://127.0.0.1:${httpPort}/api/assets`);
      assert.equal(assetsRes.status, 200);

      const pointsRes = await fetch(`http://127.0.0.1:${httpPort}/api/points/e2e_fan`);
      assert.equal(pointsRes.status, 200);
      const pointsJson = (await pointsRes.json()) as { points: number };
      assert.equal(pointsJson.points, 12);
    } finally {
      await daemon.stop();
    }
  });
});
