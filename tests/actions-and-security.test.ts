import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  AudioActionHandler,
  resolveSafeAssetPath,
} from "../src/actions/audio.action.js";
import { ChatbotActionHandler } from "../src/actions/chatbot.action.js";
import { KeystrokeActionHandler } from "../src/actions/keystroke.action.js";
import { ObsActionHandler } from "../src/actions/obs.action.js";
import { OverlayActionHandler } from "../src/actions/overlay.action.js";
import { SongQueueActionHandler } from "../src/actions/song-queue.action.js";
import {
  TtsActionHandler,
  renderTtsTemplate,
  scrubBlacklistedWords,
} from "../src/actions/tts.action.js";
import { WebhookActionHandler } from "../src/actions/webhook.action.js";
import { loadConfig } from "../src/config/load-config.js";
import type { ActionJob } from "../src/engine/rule-engine.js";

function makeJob(
  actionType: string,
  payload: Record<string, unknown> = {},
  userId = "u1",
): ActionJob {
  return {
    jobId: `j-${Math.random().toString(36).slice(2)}`,
    ruleId: "r-test",
    eventId: `e-${Math.random().toString(36).slice(2)}`,
    sessionId: "sess-test",
    actionType,
    priority: "normal",
    enqueuedAt: Date.now(),
    userId,
    payload,
  };
}

describe("Actions, Flagged Integrations & Security Isolation", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wearetik-sec-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces safe asset paths and handles missing files gracefully", async () => {
    const assetsDir = path.join(tmpDir, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    const wavPath = path.join(assetsDir, "chime.wav");
    fs.writeFileSync(wavPath, Buffer.alloc(4));

    assert.equal(resolveSafeAssetPath(assetsDir, "../secret.wav").ok, false);
    assert.equal(resolveSafeAssetPath(assetsDir, "/etc/passwd.mp3").ok, false);
    assert.equal(resolveSafeAssetPath(assetsDir, "notes.txt").ok, false);
    assert.equal(resolveSafeAssetPath(assetsDir, "chime.wav").ok, true);

    const played: string[] = [];
    const handler = new AudioActionHandler({
      assetsDir,
      player: {
        async play(filePath) {
          played.push(filePath);
        },
      },
    });

    const okRes = await handler.handle(makeJob("sound_play", { file: "chime.wav" }));
    assert.equal(okRes.played, true);
    assert.deepEqual(played, [wavPath]);

    const missingRes = await handler.handle(makeJob("sound_play", { file: "missing.wav" }));
    assert.equal(missingRes.played, false);
    assert.equal(missingRes.reason, "file_not_found");
  });

  it("filters TTS roles, templates, and blacklisted words safely", async () => {
    assert.equal(
      renderTtsTemplate("{user} sent {gift}: {message}", {
        user: "Rani",
        gift: "Rose",
        message: "gg",
      }),
      "Rani sent Rose: gg",
    );
    assert.equal(
      scrubBlacklistedWords("contains badword text", ["badword"], "drop").allowed,
      false,
    );
    assert.equal(
      scrubBlacklistedWords("contains badword text", ["badword"], "redact").text,
      "contains *** text",
    );

    const spoken: string[] = [];
    const tts = new TtsActionHandler({
      blacklist: ["forbidden"],
      allowedRoles: ["moderator", "host"],
      synthesizer: {
        async speak(text) {
          spoken.push(text);
        },
      },
    });

    const deniedRole = await tts.handle(
      makeJob("tts_speak", {
        template: "{user}: {message}",
        user: { nickname: "Viewer", role: "viewer" },
        message: "hello",
      }),
    );
    assert.equal(deniedRole.spoken, false);
    assert.equal(deniedRole.reason, "role_not_allowed:viewer");

    const deniedWord = await tts.handle(
      makeJob("tts_speak", {
        role: "moderator",
        message: "this is forbidden",
      }),
    );
    assert.equal(deniedWord.spoken, false);

    const ok = await tts.handle(
      makeJob("tts_speak", {
        role: "host",
        template: "{user} says {message}",
        user: { nickname: "Arfan" },
        message: "welcome!",
      }),
    );
    assert.equal(ok.spoken, true);
    assert.deepEqual(spoken, ["Arfan says welcome!"]);
  });

  it("dispatches overlay actions to broadcaster channels", () => {
    const calls: string[] = [];
    const overlay = new OverlayActionHandler({
      broadcastAlert: () => calls.push("alert"),
      broadcastGoalUpdate: (id) => calls.push(`goal:${id}`),
      broadcastCounterUpdate: (id) => calls.push(`counter:${id}`),
      broadcastWidgetState: (id) => calls.push(`widget:${id}`),
    });

    assert.equal(overlay.handle(makeJob("alert_show", { message: "hi" })).dispatched, true);
    assert.equal(overlay.handle(makeJob("goal_update", { goalId: "g1" })).dispatched, true);
    assert.equal(overlay.handle(makeJob("counter_update", { counterId: "c1" })).dispatched, true);
    assert.equal(overlay.handle(makeJob("widget_state", { widgetId: "w1" })).dispatched, true);
    assert.deepEqual(calls, ["alert", "goal:g1", "counter:c1", "widget:w1"]);
  });

  it("keeps all 5 Phase 2 integrations disabled by default (DEC-009)", async () => {
    const cfg = loadConfig([]);
    assert.equal(cfg.server.host, "127.0.0.1");
    assert.equal(cfg.features.webhooksEnabled, false);
    assert.equal(cfg.features.keystrokesEnabled, false);
    assert.equal(cfg.features.obsEnabled, false);
    assert.equal(cfg.features.chatbotEnabled, false);
    assert.equal(cfg.features.songQueueEnabled, false);
    assert.deepEqual(cfg.integrations.webhookAllowedHosts, []);
    assert.deepEqual(cfg.integrations.keystrokeAllowedKeys, []);

    assert.equal((await new WebhookActionHandler().handle(makeJob("webhook_post"))).reason, "feature_disabled");
    assert.equal((await new KeystrokeActionHandler().handle(makeJob("keystroke_send"))).reason, "feature_disabled");
    assert.equal((await new ObsActionHandler().handle(makeJob("obs_action"))).reason, "feature_disabled");
    assert.equal((await new ChatbotActionHandler().handle(makeJob("chat_reply"))).reason, "feature_disabled");
    assert.equal(new SongQueueActionHandler().handle(makeJob("song_enqueue")).reason, "feature_disabled");
  });

  it("enforces webhook allowlist, timeout, 5xx retry, and 4xx no-retry", async () => {
    let calls400 = 0;
    let calls500 = 0;

    const wh = new WebhookActionHandler({
      enabled: true,
      allowedHosts: ["127.0.0.1"],
      timeoutMs: 100,
      maxRetries: 2,
      baseBackoffMs: 10,
      fetchFn: async (url, init) => {
        if (String(url).includes("/bad")) {
          calls400 += 1;
          return new Response("bad", { status: 400 });
        }
        if (String(url).includes("/flaky")) {
          calls500 += 1;
          return new Response("x", { status: calls500 < 2 ? 500 : 200 });
        }
        if (String(url).includes("/slow")) {
          return new Promise((_res, rej) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              rej(err);
            });
          });
        }
        return new Response("ok", { status: 200 });
      },
    });

    assert.equal(
      (await wh.handle(makeJob("webhook_post", { url: "https://evil.example.com" }))).reason,
      "url_not_allowlisted",
    );
    assert.equal((await wh.handle(makeJob("webhook_post", { url: "http://127.0.0.1:9/bad" }))).executed, false);
    assert.equal(calls400, 1);
    assert.equal((await wh.handle(makeJob("webhook_post", { url: "http://127.0.0.1:9/flaky" }))).executed, true);
    assert.equal(calls500, 2);
    assert.equal((await wh.handle(makeJob("webhook_post", { url: "http://127.0.0.1:9/slow" }))).reason, "timeout");
  });

  it("enforces keystroke allowlist, OBS backoff, chatbot limits, and song-queue persistence", async () => {
    let nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    const ks = new KeystrokeActionHandler({
      enabled: true,
      allowedKeys: ["F1"],
      rateLimitMs: 500,
      now: () => nowMs,
      sender: { async sendKey() {} },
    });
    assert.equal((await ks.handle(makeJob("keystroke_send", { key: "F9" }))).reason, "key_not_allowlisted");
    assert.equal((await ks.handle(makeJob("keystroke_send", { key: "F1" }))).executed, true);
    assert.equal((await ks.handle(makeJob("keystroke_send", { key: "F1" }))).reason, "rate_limited");

    let connectCalls = 0;
    const obs = new ObsActionHandler({
      enabled: true,
      allowedScenes: ["Main"],
      client: {
        isConnected: () => false,
        async connect() {
          connectCalls += 1;
          throw new Error("offline");
        },
        async setScene() {},
        async setSourceVisible() {},
      },
    });
    assert.equal((await obs.handle(makeJob("obs_action", { command: "set_scene", sceneName: "Main" }))).reason, "obs_unavailable");
    assert.equal((await obs.handle(makeJob("obs_action", { command: "set_scene", sceneName: "Main" }))).reason, "obs_unavailable");
    assert.equal(connectCalls, 1);

    const bot = new ChatbotActionHandler({
      enabled: true,
      allowedCommands: ["!goal"],
      blacklist: ["spam"],
      rateLimitMs: 1000,
      perUserRateLimitMs: 3000,
      now: () => nowMs,
      sender: { async sendReply() {} },
    });
    assert.equal((await bot.handle(makeJob("chat_reply", { command: "!other", message: "ok" }))).reason, "command_not_allowlisted");
    assert.equal((await bot.handle(makeJob("chat_reply", { command: "!goal", message: "spam" }))).reason, "blacklisted_word:spam");
    assert.equal((await bot.handle(makeJob("chat_reply", { command: "!goal", message: "40/100" }, "u1"))).executed, true);

    const queueFile = path.join(tmpDir, "song-queue.json");
    const sq1 = new SongQueueActionHandler({ enabled: true, storageFile: queueFile, maxSize: 2 });
    assert.equal(sq1.handle(makeJob("song_enqueue", { title: "Track A", artist: "Artist" })).executed, true);
    assert.equal(sq1.handle(makeJob("song_enqueue", { title: "track a", artist: "artist" })).reason, "duplicate_track");
    assert.equal(sq1.handle(makeJob("song_enqueue", { title: "Track B" })).executed, true);
    assert.equal(sq1.handle(makeJob("song_enqueue", { title: "Track C" })).reason, "queue_full");

    const sq2 = new SongQueueActionHandler({ enabled: true, storageFile: queueFile, maxSize: 2 });
    assert.equal(sq2.list().length, 2);
    assert.equal(sq2.next()?.title, "Track A");
  });

  it("rejects non-loopback server host unless allow_non_local = true", () => {
    const badToml = path.join(tmpDir, "bad.toml");
    fs.writeFileSync(
      badToml,
      `[server]\nhost = "0.0.0.0"\nport = 3100\nallow_non_local = false\n`,
      "utf8",
    );
    assert.throws(() => loadConfig(["--config", badToml]), /non-loopback/);
  });

  it("contains zero secret/DB files and zero external CDN URLs under public/", () => {
    const publicDir = path.resolve("public");
    const forbiddenExts = new Set([".sqlite", ".db", ".env", ".pem", ".key"]);
    const stack = [publicDir];

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
          continue;
        }
        const ext = path.extname(entry.name).toLowerCase();
        assert.equal(forbiddenExts.has(ext), false, `Forbidden file in public/: ${entry.name}`);
        if (ext === ".html" || ext === ".css" || ext === ".js") {
          const content = fs.readFileSync(full, "utf8");
          assert.equal(/https?:\/\//i.test(content), false, `External URL found in ${entry.name}`);
        }
      }
    }
  });
});
