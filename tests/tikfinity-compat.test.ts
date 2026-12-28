import assert from "node:assert/strict";
import { describe, it } from "node:test";
import WebSocket from "ws";
import { formatGameBridgePayload } from "../src/actions/game-bridge.action.js";
import { executeWebhookAction } from "../src/actions/webhook.action.js";
import { loadConfig } from "../src/config/load-config.js";
import type { LiveEvent } from "../src/connectors/event-source.js";
import type { ActionJob } from "../src/engine/rule-engine.js";
import {
  TikFinityCompatWsServer,
  interpolateTikFinityPlaceholders,
  toTikFinityEvent,
} from "../src/integrations/tikfinity-compat.ws.js";

function makeEvent(overrides: Partial<LiveEvent> = {}): LiveEvent {
  return {
    eventId: "ev-tf-1",
    type: "gift",
    sessionId: "sess-tf",
    timestamp: new Date().toISOString(),
    source: "tiktok-live",
    user: {
      userId: "12345",
      uniqueId: "arfan_live",
      nickname: "Arfan",
      profilePictureUrl: "https://example.invalid/p.png",
      isModerator: true,
      isSubscriber: false,
    },
    payload: {
      giftId: "5655",
      giftName: "Rose",
      diamondCount: 1,
      repeatCount: 5,
      repeatEnd: true,
      giftPictureUrl: "https://example.invalid/g.png",
    },
    ...overrides,
  };
}

describe("TikFinity Drop-In Game Compatibility (Issue #13)", () => {
  it("stays disabled by default and rejects non-loopback host when enabled", () => {
    const cfg = loadConfig([]);
    assert.equal(cfg.features.tikfinityCompatEnabled, false);
    assert.equal(cfg.integrations.tikfinityCompat.host, "127.0.0.1");
    assert.equal(cfg.integrations.tikfinityCompat.port, 21213);

    assert.throws(
      () => new TikFinityCompatWsServer({ enabled: true, host: "0.0.0.0", port: 21213 }),
      /loopback/,
    );
  });

  it("translates LiveEvent into TikFinity flat { event, data } schemas", () => {
    const gift = toTikFinityEvent(makeEvent());
    assert.equal(gift?.event, "gift");
    assert.equal(gift?.data.username, "arfan_live");
    assert.equal(gift?.data.giftId, 5655);
    assert.equal(gift?.data.totalCoinCount, 5);
    assert.equal(gift?.data.profilePictureUrl, "https://example.invalid/p.png");

    const chat = toTikFinityEvent(
      makeEvent({ type: "chat", payload: { comment: "!spawn tnt" } }),
    );
    assert.equal(chat?.event, "chat");
    assert.equal(chat?.data.comment, "!spawn tnt");
    assert.equal(chat?.data.isModerator, true);

    assert.equal(toTikFinityEvent(makeEvent({ type: "join", payload: {} }))?.event, "member");
    assert.equal(
      toTikFinityEvent(makeEvent({ type: "viewer_count", payload: { viewerCount: 88 } }))?.event,
      "roomUser",
    );
    assert.equal(toTikFinityEvent(makeEvent({ type: "room_status", payload: {} })), null);
  });

  it("broadcasts flat TikFinity JSON frames over ws://127.0.0.1:<port>/", async () => {
    const port = 21299;
    const compat = new TikFinityCompatWsServer({ enabled: true, host: "127.0.0.1", port });
    await compat.start();

    try {
      const received: Array<{ event: string; data: Record<string, unknown> }> = [];
      const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
      ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
      await new Promise<void>((res, rej) => {
        ws.once("open", () => res());
        ws.once("error", rej);
      });

      assert.equal(compat.broadcastLiveEvent(makeEvent()), true);
      await new Promise((r) => setTimeout(r, 80));
      ws.close();

      assert.equal(received.length, 1);
      assert.equal(received[0]?.event, "gift");
      assert.equal(received[0]?.data.giftName, "Rose");
      assert.equal(received[0]?.data.totalCoinCount, 5);
    } finally {
      await compat.close();
    }
  });

  it("interpolates TikFinity %placeholders% in webhooks and game-bridge commands", async () => {
    const job: ActionJob = {
      jobId: "j-tf",
      ruleId: "r-tf",
      eventId: "e-tf",
      sessionId: "s-tf",
      actionType: "webhook_post",
      priority: "normal",
      enqueuedAt: Date.now(),
      userId: "12345",
      payload: {
        url: "http://127.0.0.1:9999/mc",
        bodyTemplate: '{"cmd":"give %username% diamond %coins%","gift":"%giftName%"}',
        command: "summon tnt %username% %repeatCount%",
        user: { userId: "12345", uniqueId: "arfan_live", nickname: "Arfan" },
        eventPayload: { giftId: "5655", giftName: "Rose", diamondCount: 2, repeatCount: 3 },
      },
    };

    assert.equal(
      interpolateTikFinityPlaceholders("%nickname% sent %giftName% (%coins%)", job),
      "Arfan sent Rose (6)",
    );

    const mcPayload = formatGameBridgePayload("minecraft", job);
    assert.equal(mcPayload.mcCommand, "summon tnt arfan_live 3");

    let sentBody = "";
    const whRes = await executeWebhookAction(job, {
      enabled: true,
      allowedHosts: ["127.0.0.1"],
      fetchFn: async (_url, init) => {
        sentBody = String(init?.body ?? "");
        return new Response("ok", { status: 200 });
      },
    });
    assert.equal(whRes.executed, true);
    assert.equal(sentBody, '{"cmd":"give arfan_live diamond 6","gift":"Rose"}');
  });
});
