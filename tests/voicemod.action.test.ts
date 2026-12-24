import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  VoicemodActionHandler,
  executeVoicemodAction,
} from "../src/actions/voicemod.action.js";
import type { ActionJob } from "../src/engine/rule-engine.js";

function makeJob(payload: Record<string, unknown> = {}): ActionJob {
  return {
    jobId: "job-vm-1",
    ruleId: "rule-vm-1",
    eventId: "evt-vm-1",
    sessionId: "sess-vm",
    actionType: "voicemod_action",
    priority: "normal",
    enqueuedAt: Date.now(),
    payload,
  };
}

describe("VoicemodActionHandler (Issue #11)", () => {
  it("returns no-op when disabled by default", async () => {
    const res = await executeVoicemodAction(makeJob({ voiceId: "robot" }));
    assert.equal(res.executed, false);
    assert.equal(res.reason, "feature_disabled");
  });

  it("switches voice, schedules timed revert, and replaces prior timer on burst", async () => {
    const selected: string[] = [];
    const vm = new VoicemodActionHandler({
      enabled: true,
      defaultVoiceId: "clean",
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { voiceId?: string };
        selected.push(body.voiceId ?? "");
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    try {
      const r1 = await vm.handle(makeJob({ voiceId: "robot", durationMs: 80 }));
      assert.equal(r1.executed, true);
      assert.equal(r1.revertScheduled, true);

      // Newer switch replaces the previous revert timer
      const r2 = await vm.handle(makeJob({ voiceId: "chipmunk", durationMs: 50 }));
      assert.equal(r2.executed, true);
      assert.equal(vm.getActiveVoiceId(), "chipmunk");

      await new Promise((r) => setTimeout(r, 110));
      assert.deepEqual(selected, ["robot", "chipmunk", "clean"]);
    } finally {
      vm.dispose();
    }
  });

  it("handles invalid voiceId, timeout abort, and offline bridge cleanly", async () => {
    const vmOffline = new VoicemodActionHandler({
      enabled: true,
      timeoutMs: 100,
      fetchFn: async (url, init) => {
        if (String(url).includes("offline")) {
          throw new Error("ECONNREFUSED");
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

    assert.equal(
      (await vmOffline.handle(makeJob({ voiceId: "../evil" }))).reason,
      "invalid_voice_id",
    );
    assert.equal(
      (await vmOffline.handle(makeJob({ voiceId: "robot" }))).reason,
      "timeout",
    );

    const vmDown = new VoicemodActionHandler({
      enabled: true,
      bridgeUrl: "http://offline.local",
      fetchFn: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(
      (await vmDown.handle(makeJob({ voiceId: "robot" }))).reason,
      "voicemod_offline",
    );
  });
});
