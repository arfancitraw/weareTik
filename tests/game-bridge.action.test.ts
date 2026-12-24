import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  GameBridgeActionHandler,
  executeGameBridgeAction,
  formatGameBridgePayload,
} from "../src/actions/game-bridge.action.js";
import { loadConfig } from "../src/config/load-config.js";
import type { ActionJob } from "../src/engine/rule-engine.js";

function makeJob(payload: Record<string, unknown> = {}): ActionJob {
  return {
    jobId: "job-gb-1",
    ruleId: "rule-gb-1",
    eventId: "evt-gb-1",
    sessionId: "sess-gb",
    actionType: "game_bridge_action",
    priority: "normal",
    enqueuedAt: Date.now(),
    userId: "u1",
    payload,
  };
}

describe("GameBridgeActionHandler (Issue #10)", () => {
  it("returns no-op when disabled by default and formats target payloads", async () => {
    const disabled = await executeGameBridgeAction(makeJob({ command: "spawn_tnt" }));
    assert.equal(disabled.executed, false);
    assert.equal(disabled.reason, "feature_disabled");

    const mc = formatGameBridgePayload("minecraft", makeJob({ command: "summon zombie" }));
    assert.equal(mc.protocol, "mc-relay-v1");
    assert.equal(mc.mcCommand, "summon zombie");

    const gta = formatGameBridgePayload("gta5", makeJob({ command: "spawn_car" }));
    assert.equal(gta.protocol, "gta5-relay-v1");
    assert.equal(gta.action, "spawn_car");

    const rbx = formatGameBridgePayload("roblox", makeJob({ command: "DropCoin" }));
    assert.equal(rbx.protocol, "roblox-relay-v1");
    assert.equal(rbx.remoteEvent, "DropCoin");
  });

  it("rejects unsafe relay schemes and non-allowlisted hosts", async () => {
    const gb = new GameBridgeActionHandler({ enabled: true, allowedHosts: ["127.0.0.1"] });
    assert.equal(
      (await gb.handle(makeJob({ relayUrl: "file:///tmp/relay" }))).reason,
      "unsupported_protocol",
    );
    assert.equal(
      (await gb.handle(makeJob({ relayUrl: "https://evil.example.com/relay" }))).reason,
      "relay_not_allowlisted",
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wearetik-gb-"));
    const badPath = path.join(tmpDir, "bad.toml");
    fs.writeFileSync(
      badPath,
      `[features]\ngame_bridge = true\n[integrations.game_bridge]\nrelay_url = "ftp://127.0.0.1/relay"\n`,
      "utf8",
    );
    try {
      assert.throws(() => loadConfig(["--config", badPath]), /Unsafe game_bridge\.relay_url scheme/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("delivers formatted payload to local mock HTTP relay and enforces rate limit", async () => {
    let receivedBody = "";
    let receivedHeaders: http.IncomingHttpHeaders = {};
    const server = http.createServer((req, res) => {
      receivedHeaders = req.headers;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        receivedBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const gb = new GameBridgeActionHandler({
        enabled: true,
        target: "minecraft",
        relayUrl: `http://127.0.0.1:${port}/relay`,
        allowedHosts: ["127.0.0.1"],
        maxActionsPerMinute: 1,
      });

      const ok = await gb.handle(makeJob({ command: "give_diamond" }));
      assert.equal(ok.executed, true);
      assert.equal(ok.target, "minecraft");
      assert.equal(receivedHeaders["x-wearetik-job-id"], "job-gb-1");
      assert.equal(receivedHeaders["x-wearetik-target"], "minecraft");
      const parsed = JSON.parse(receivedBody) as { protocol?: string; eventId?: string };
      assert.equal(parsed.protocol, "mc-relay-v1");
      assert.equal(parsed.eventId, "evt-gb-1");

      const limited = await gb.handle(makeJob({ command: "give_diamond" }));
      assert.equal(limited.executed, false);
      assert.equal(limited.reason, "rate_limited_per_minute");
    } finally {
      await new Promise<void>((res) => server.close(() => res()));
    }
  });

  it("retries 5xx, does not retry 4xx, and aborts on timeout", async () => {
    let calls400 = 0;
    let calls500 = 0;
    const gb = new GameBridgeActionHandler({
      enabled: true,
      allowedHosts: ["127.0.0.1"],
      timeoutMs: 100,
      maxRetries: 2,
      baseBackoffMs: 10,
      randomFn: () => 0,
      fetchFn: async (url, init) => {
        if (String(url).includes("/400")) {
          calls400 += 1;
          return new Response("bad", { status: 400 });
        }
        if (String(url).includes("/500")) {
          calls500 += 1;
          return new Response("err", { status: calls500 < 2 ? 500 : 200 });
        }
        return new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            rej(err);
          });
        });
      },
    });

    assert.equal((await gb.handle(makeJob({ relayUrl: "http://127.0.0.1:9/400" }))).executed, false);
    assert.equal(calls400, 1);

    assert.equal((await gb.handle(makeJob({ relayUrl: "http://127.0.0.1:9/500" }))).executed, true);
    assert.equal(calls500, 2);

    assert.equal((await gb.handle(makeJob({ relayUrl: "http://127.0.0.1:9/slow" }))).reason, "timeout");
  });
});
