import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config/load-config.js";
import type { ActionJob } from "../src/engine/rule-engine.js";
import { StreamDeckBridge } from "../src/integrations/stream-deck.bridge.js";
import {
  StreamerBotBridge,
  type StreamerBotSocket,
} from "../src/integrations/streamer-bot.bridge.js";

function makeJob(payload: Record<string, unknown> = {}): ActionJob {
  return {
    jobId: "job-sb-1",
    ruleId: "rule-sb-1",
    eventId: "evt-sb-1",
    sessionId: "sess-sb",
    actionType: "streamer_bot_action",
    priority: "normal",
    enqueuedAt: Date.now(),
    payload,
  };
}

describe("Automation Bridges: Streamer.bot & Stream Deck (Issue #11)", () => {
  it("keeps voicemod, streamer_bot, and stream_deck disabled by default", async () => {
    const cfg = loadConfig([]);
    assert.equal(cfg.features.voicemodEnabled, false);
    assert.equal(cfg.features.streamerBotEnabled, false);
    assert.equal(cfg.features.streamDeckEnabled, false);
    assert.equal(cfg.integrations.streamDeck.allowLanBind, false);

    const sb = new StreamerBotBridge();
    assert.equal((await sb.dispatchAction(makeJob({ actionName: "Shoutout" }))).reason, "feature_disabled");

    const sd = new StreamDeckBridge();
    assert.equal((await sd.emitTrigger("btn-1")).reason, "feature_disabled");
  });

  it("enforces Streamer.bot action_allowlist, ack handling, and reconnect", async () => {
    let open = false;
    let onMessage: ((d: string) => void) | undefined;
    let onClose: (() => void) | undefined;
    const sent: string[] = [];
    let connectCount = 0;

    const sock: StreamerBotSocket = {
      isOpen: () => open,
      async connect() {
        connectCount += 1;
        open = true;
      },
      async send(data) {
        sent.push(data);
        const parsed = JSON.parse(data) as { id?: string };
        setTimeout(() => onMessage?.(JSON.stringify({ id: parsed.id, status: "ok" })), 10);
      },
      async close() {
        open = false;
      },
      onMessage(h) {
        onMessage = h;
      },
      onClose(h) {
        onClose = h;
      },
    };

    const sb = new StreamerBotBridge({
      enabled: true,
      actionAllowlist: ["AllowedAction"],
      baseBackoffMs: 25,
      timeoutMs: 500,
      socketFactory: () => sock,
    });

    try {
      assert.equal(
        (await sb.dispatchAction(makeJob({ actionName: "ForbiddenAction" }))).reason,
        "action_not_allowlisted",
      );

      const ok = await sb.dispatchAction(makeJob({ actionName: "AllowedAction" }), {
        awaitAck: true,
      });
      assert.equal(ok.executed, true);
      assert.equal(sent.length, 1);

      // Simulate unexpected drop -> reconnect
      open = false;
      onClose?.();
      await new Promise((r) => setTimeout(r, 70));
      assert.ok(connectCount >= 2);
      assert.equal(sb.isConnected(), true);
    } finally {
      await sb.stop();
    }
  });

  it("enforces Stream Deck rate_limit_per_sec and allow_lan_bind = false", async () => {
    const broadcasted: string[] = [];
    let nowMs = 5000;

    const sdWs = new StreamDeckBridge({
      enabled: true,
      bridgeMode: "ws_hub",
      rateLimitPerSec: 2,
      now: () => nowMs,
      wsBroadcaster: {
        broadcastBridgeEvent: (ch) => broadcasted.push(ch),
      },
    });

    assert.equal((await sdWs.emitTrigger("btn-1")).executed, true);
    assert.equal((await sdWs.emitTrigger("btn-2")).executed, true);
    assert.equal((await sdWs.emitTrigger("btn-3")).reason, "rate_limited");
    nowMs += 1100;
    assert.equal((await sdWs.emitTrigger("btn-3")).executed, true);
    assert.equal(broadcasted.length, 3);
    assert.equal(broadcasted[0], "bridge:stream_deck");

    const sdLan = new StreamDeckBridge({
      enabled: true,
      bridgeMode: "webhook",
      allowLanBind: false,
      webhookUrl: "http://192.168.1.50:4568/hook",
      fetchFn: async () => new Response("ok", { status: 200 }),
    });
    assert.equal((await sdLan.emitTrigger("btn-lan")).reason, "lan_bind_disallowed");
  });
});
