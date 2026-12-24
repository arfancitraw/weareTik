import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  WebhookActionHandler,
  executeWebhookAction,
  redactHeaders,
} from "../src/actions/webhook.action.js";
import { loadConfig } from "../src/config/load-config.js";
import type { ActionJob } from "../src/engine/rule-engine.js";

function makeJob(payload: Record<string, unknown> = {}): ActionJob {
  return {
    jobId: "job-wh-1",
    ruleId: "rule-wh-1",
    eventId: "evt-wh-1",
    sessionId: "sess-wh",
    actionType: "webhook_post",
    priority: "normal",
    enqueuedAt: Date.now(),
    payload,
  };
}

describe("WebhookActionHandler (Issue #08)", () => {
  it("returns no-op when disabled by default and rejects unsafe schemes/hosts", async () => {
    const disabled = await executeWebhookAction(makeJob({ url: "http://127.0.0.1:9/hook" }));
    assert.equal(disabled.executed, false);
    assert.equal(disabled.reason, "feature_disabled");

    const wh = new WebhookActionHandler({ enabled: true, allowedHosts: ["127.0.0.1"] });
    assert.equal((await wh.handle(makeJob({ url: "file:///etc/passwd" }))).reason, "unsupported_protocol");
    assert.equal((await wh.handle(makeJob({ url: "gopher://127.0.0.1/1" }))).reason, "unsupported_protocol");
    assert.equal((await wh.handle(makeJob({ url: "https://blocked.example.com/hook" }))).reason, "url_not_allowlisted");
  });

  it("redacts sensitive headers before logging", () => {
    const redacted = redactHeaders({
      "Content-Type": "application/json",
      Authorization: "Bearer super-secret",
      "X-API-Key": "12345",
      "x-wearetik-job-id": "job-1",
    });
    assert.equal(redacted["Content-Type"], "application/json");
    assert.equal(redacted.Authorization, "[REDACTED]");
    assert.equal(redacted["X-API-Key"], "[REDACTED]");
    assert.equal(redacted["x-wearetik-job-id"], "job-1");
  });

  it("delivers POST with correlation headers to local mock HTTP server", async () => {
    let receivedHeaders: http.IncomingHttpHeaders = {};
    let receivedBody = "";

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
      const result = await executeWebhookAction(
        makeJob({
          url: `http://127.0.0.1:${port}/hook`,
          body: { hello: "world" },
        }),
        { enabled: true, allowedHosts: ["127.0.0.1"], timeoutMs: 2000 },
      );

      assert.equal(result.executed, true);
      assert.equal(result.statusCode, 200);
      assert.equal(receivedHeaders["x-wearetik-job-id"], "job-wh-1");
      assert.equal(receivedHeaders["x-wearetik-rule-id"], "rule-wh-1");
      const parsed = JSON.parse(receivedBody) as { data?: { hello?: string } };
      assert.equal(parsed.data?.hello, "world");
    } finally {
      await new Promise<void>((res) => server.close(() => res()));
    }
  });

  it("retries 5xx with jitter, does not retry 4xx, and aborts on timeout", async () => {
    let calls500 = 0;
    let calls400 = 0;
    const wh = new WebhookActionHandler({
      enabled: true,
      allowedHosts: ["127.0.0.1"],
      timeoutMs: 100,
      maxRetries: 2,
      baseBackoffMs: 10,
      randomFn: () => 0.5,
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

    assert.equal((await wh.handle(makeJob({ url: "http://127.0.0.1:9/400" }))).executed, false);
    assert.equal(calls400, 1);

    const retryOk = await wh.handle(makeJob({ url: "http://127.0.0.1:9/500" }));
    assert.equal(retryOk.executed, true);
    assert.equal(calls500, 2);

    const timedOut = await wh.handle(makeJob({ url: "http://127.0.0.1:9/slow" }));
    assert.equal(timedOut.executed, false);
    assert.equal(timedOut.reason, "timeout");
  });

  it("rejects malformed webhook_allowed_hosts entries in loadConfig()", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wearetik-cfg-"));
    const badPath = path.join(tmpDir, "bad.toml");
    fs.writeFileSync(
      badPath,
      `[integrations]\nwebhook_allowed_hosts = ["https://bad.example.com"]\n`,
      "utf8",
    );
    try {
      assert.throws(() => loadConfig(["--config", badPath]), /Invalid webhook_allowed_hosts/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
