import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObsActionHandler, type ObsClient } from "../src/actions/obs.action.js";
import type { ActionJob } from "../src/engine/rule-engine.js";

function makeJob(payload: Record<string, unknown> = {}): ActionJob {
  return {
    jobId: "job-obs-1",
    ruleId: "rule-obs-1",
    eventId: "evt-obs-1",
    sessionId: "sess-obs",
    actionType: "obs_action",
    priority: "normal",
    enqueuedAt: Date.now(),
    payload,
  };
}

describe("ObsActionHandler (Issue #08)", () => {
  it("returns no-op when disabled by default", async () => {
    const obs = new ObsActionHandler();
    const res = await obs.handle(makeJob({ command: "set_scene", sceneName: "Main" }));
    assert.equal(res.executed, false);
    assert.equal(res.reason, "feature_disabled");
  });

  it("supports set_scene, set_source_visibility, and trigger_hotkey with allowlists", async () => {
    const calls: string[] = [];
    const client: ObsClient = {
      isConnected: () => true,
      async connect() {},
      async setScene(name) {
        calls.push(`scene:${name}`);
      },
      async setSourceVisible(name, visible) {
        calls.push(`source:${name}:${visible}`);
      },
      async triggerHotkey(name) {
        calls.push(`hotkey:${name}`);
      },
    };

    const obs = new ObsActionHandler({
      enabled: true,
      allowedScenes: ["Main"],
      allowedSources: ["Webcam"],
      allowedHotkeys: ["ToggleMute"],
      client,
    });

    assert.equal(
      (await obs.handle(makeJob({ command: "set_scene", sceneName: "Main" }))).executed,
      true,
    );
    assert.equal(
      (await obs.handle(makeJob({ command: "set_scene", sceneName: "Hidden" }))).reason,
      "scene_not_allowlisted",
    );
    assert.equal(
      (
        await obs.handle(
          makeJob({ command: "set_source_visibility", sourceName: "Webcam", visible: false }),
        )
      ).executed,
      true,
    );
    assert.equal(
      (await obs.handle(makeJob({ command: "trigger_hotkey", hotkeyName: "ToggleMute" }))).executed,
      true,
    );
    assert.equal(
      (await obs.handle(makeJob({ command: "trigger_hotkey", hotkeyName: "Forbidden" }))).reason,
      "hotkey_not_allowlisted",
    );

    assert.deepEqual(calls, ["scene:Main", "source:Webcam:false", "hotkey:ToggleMute"]);
  });

  it("reconnects after drop and handles command timeouts cleanly", async () => {
    let connected = false;
    let connectAttempts = 0;
    let nowMs = Date.parse("2026-12-24T12:00:00.000Z");

    const client: ObsClient = {
      isConnected: () => connected,
      async connect() {
        connectAttempts += 1;
        if (connectAttempts === 1) {
          throw new Error("auth failed");
        }
        connected = true;
      },
      async setScene(name) {
        if (name === "SlowScene") {
          await new Promise((r) => setTimeout(r, 250));
        }
      },
      async setSourceVisible() {},
    };

    const obs = new ObsActionHandler({
      enabled: true,
      allowedScenes: ["Main", "SlowScene"],
      timeoutMs: 100,
      baseBackoffMs: 1000,
      now: () => nowMs,
      client,
    });

    const fail1 = await obs.handle(makeJob({ command: "set_scene", sceneName: "Main" }));
    assert.equal(fail1.executed, false);
    assert.equal(fail1.reason, "obs_unavailable");
    assert.equal(connectAttempts, 1);

    // Within backoff window -> does not hammer OBS
    const failBackoff = await obs.handle(makeJob({ command: "set_scene", sceneName: "Main" }));
    assert.equal(failBackoff.reason, "obs_unavailable");
    assert.equal(connectAttempts, 1);

    // After backoff -> reconnects and succeeds
    nowMs += 1500;
    const recovered = await obs.handle(makeJob({ command: "set_scene", sceneName: "Main" }));
    assert.equal(recovered.executed, true);
    assert.equal(connectAttempts, 2);

    // Timeout returns structured error without throwing
    const timedOut = await obs.handle(makeJob({ command: "set_scene", sceneName: "SlowScene" }));
    assert.equal(timedOut.executed, false);
    assert.equal(timedOut.reason, "timeout");
  });
});
