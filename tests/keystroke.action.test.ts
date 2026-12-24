import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  KeystrokeActionHandler,
  executeKeystrokeAction,
  type KeystrokeDriver,
} from "../src/actions/keystroke.action.js";
import type { ActionJob } from "../src/engine/rule-engine.js";

function makeJob(payload: Record<string, unknown> = {}): ActionJob {
  return {
    jobId: "job-ks-1",
    ruleId: "rule-ks-1",
    eventId: "evt-ks-1",
    sessionId: "sess-ks",
    actionType: "keystroke_send",
    priority: "normal",
    enqueuedAt: Date.now(),
    payload,
  };
}

describe("KeystrokeActionHandler (Issue #10)", () => {
  it("returns no-op when disabled by default", async () => {
    const res = await executeKeystrokeAction(makeJob({ key: "F1" }));
    assert.equal(res.executed, false);
    assert.equal(res.reason, "feature_disabled");
  });

  it("enforces allowlist, clamps hold duration, and handles tap/hold via driver", async () => {
    const calls: string[] = [];
    const driver: KeystrokeDriver = {
      async tap(key) {
        calls.push(`tap:${key}`);
      },
      async hold(key, durationMs) {
        calls.push(`hold:${key}:${durationMs}`);
      },
    };

    let nowMs = 0;
    const ks = new KeystrokeActionHandler({
      enabled: true,
      allowedKeys: ["F1", "Space"],
      rateLimitMs: 0,
      maxHoldMs: 500,
      maxActionsPerMinute: 10,
      now: () => nowMs,
      driver,
    });

    assert.equal((await ks.handle(makeJob({ key: "F9" }))).reason, "key_not_allowlisted");
    assert.equal((await ks.handle(makeJob({ key: "ctrl+c" }))).reason, "invalid_key");

    const tapRes = await ks.handle(makeJob({ key: "F1" }));
    assert.equal(tapRes.executed, true);
    assert.equal(tapRes.mode, "tap");

    const holdClamped = await ks.handle(makeJob({ key: "Space", durationMs: 99999 }));
    assert.equal(holdClamped.executed, true);
    assert.equal(holdClamped.mode, "hold");
    assert.equal(holdClamped.durationMs, 500);

    assert.deepEqual(calls, ["tap:F1", "hold:Space:500"]);
  });

  it("throttles bursts via maxActionsPerMinute and recovers from driver errors", async () => {
    let nowMs = 1000;
    const ks = new KeystrokeActionHandler({
      enabled: true,
      allowedKeys: ["F1"],
      rateLimitMs: 0,
      maxActionsPerMinute: 2,
      now: () => nowMs,
      driver: {
        async tap() {},
        async hold() {},
      },
    });

    assert.equal((await ks.handle(makeJob({ key: "F1" }))).executed, true);
    assert.equal((await ks.handle(makeJob({ key: "F1" }))).executed, true);
    assert.equal((await ks.handle(makeJob({ key: "F1" }))).reason, "rate_limited_per_minute");

    nowMs += 60_000;
    assert.equal((await ks.handle(makeJob({ key: "F1" }))).executed, true);

    const errHandler = new KeystrokeActionHandler({
      enabled: true,
      allowedKeys: ["F1"],
      driver: {
        async tap() {
          throw new Error("driver failed");
        },
        async hold() {},
      },
    });
    const failed = await errHandler.handle(makeJob({ key: "F1" }));
    assert.equal(failed.executed, false);
    assert.equal(failed.reason, "sender_error");
  });
});
