import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  ChatbotActionHandler,
  executeChatbotAction,
  renderChatbotTemplate,
} from "../src/actions/chatbot.action.js";
import type { ActionJob } from "../src/engine/rule-engine.js";
import { SqliteStore } from "../src/storage/sqlite.db.js";

function makeJob(
  overrides: Partial<ActionJob> = {},
  payload: Record<string, unknown> = {},
): ActionJob {
  return {
    jobId: "job-chat-1",
    ruleId: "rule-chat-1",
    eventId: `evt-${Math.random().toString(36).slice(2)}`,
    sessionId: "sess-chat",
    actionType: "chat_reply",
    priority: "normal",
    enqueuedAt: Date.now(),
    userId: "u1",
    payload,
    ...overrides,
  };
}

describe("ChatbotActionHandler & Viewer Points (Issue #09)", () => {
  let store: SqliteStore;

  beforeEach(() => {
    store = new SqliteStore(":memory:");
    store.resetCommunityTables();
  });

  afterEach(() => {
    store.close();
  });

  it("returns no-op when disabled by default", async () => {
    const res = await executeChatbotAction(
      makeJob({}, { command: "!points", message: "hi" }),
    );
    assert.equal(res.executed, false);
    assert.equal(res.reason, "feature_disabled");
  });

  it("interpolates templates with points/level and scrubs blacklisted words", async () => {
    assert.equal(
      renderChatbotTemplate("{user} ({points} pts, lvl {level}) used {command}: {message}", {
        user: "Budi",
        points: 400,
        level: 3,
        command: "!points",
        message: "gg",
      }),
      "Budi (400 pts, lvl 3) used !points: gg",
    );

    const sent: string[] = [];
    const bot = new ChatbotActionHandler({
      enabled: true,
      allowedCommands: ["!points"],
      blacklist: ["badword"],
      rateLimitMs: 0,
      perUserRateLimitMs: 0,
      sender: {
        async sendReply(msg) {
          sent.push(msg);
        },
      },
    });

    const blocked = await bot.handle(
      makeJob({}, { command: "!points", message: "contains badword" }),
    );
    assert.equal(blocked.executed, false);
    assert.equal(blocked.reason, "blacklisted_word:badword");

    const ok = await bot.handle(
      makeJob(
        {},
        {
          command: "!points",
          template: "{user} has {points} pts (lvl {level})",
          user: { nickname: "Rani" },
          points: 400,
          level: 3,
        },
      ),
    );
    assert.equal(ok.executed, true);
    assert.deepEqual(sent, ["Rani has 400 pts (lvl 3)"]);
  });

  it("enforces global, per-rule, and per-user rate limits even with low fake clock", async () => {
    let nowMs = 0; // Explicitly verify undefined-safe rate-limit check
    const sent: string[] = [];
    const bot = new ChatbotActionHandler({
      enabled: true,
      allowedCommands: ["!hi", "!bye"],
      rateLimitMs: 500,
      perRuleRateLimitMs: 1500,
      perUserRateLimitMs: 3000,
      now: () => nowMs,
      sender: {
        async sendReply(m) {
          sent.push(m);
        },
      },
    });

    assert.equal(
      (await bot.handle(makeJob({ ruleId: "r1", userId: "u1" }, { command: "!hi", message: "1" }))).executed,
      true,
    );
    assert.equal(
      (await bot.handle(makeJob({ ruleId: "r2", userId: "u2" }, { command: "!bye", message: "2" }))).reason,
      "rate_limited_global",
    );
    nowMs = 600;
    assert.equal(
      (await bot.handle(makeJob({ ruleId: "r1", userId: "u2" }, { command: "!hi", message: "3" }))).reason,
      "rate_limited_rule",
    );
    nowMs = 1600;
    assert.equal(
      (await bot.handle(makeJob({ ruleId: "r2", userId: "u1" }, { command: "!bye", message: "4" }))).reason,
      "rate_limited_user",
    );
    assert.equal(
      (await bot.handle(makeJob({ ruleId: "r2", userId: "u2" }, { command: "!bye", message: "5" }))).executed,
      true,
    );
    assert.deepEqual(sent, ["1", "5"]);
  });

  it("isolates transport errors without throwing", async () => {
    const bot = new ChatbotActionHandler({
      enabled: true,
      allowedCommands: ["!hi"],
      sender: {
        async sendReply() {
          throw new Error("transport offline");
        },
      },
    });
    const res = await bot.handle(makeJob({}, { command: "!hi", message: "hello" }));
    assert.equal(res.executed, false);
    assert.equal(res.reason, "sender_error");
  });

  it("persists viewer points idempotently by eventId and prevents negative spend", () => {
    const first = store.awardPoints({
      eventId: "ev-1",
      userId: "u1",
      uniqueId: "arfan_live",
      nickname: "Arfan",
      delta: 400,
      levelBase: 100,
    });
    assert.equal(first.awarded, true);
    assert.equal(first.viewer.points, 400);
    assert.equal(first.viewer.level, 3); // floor(sqrt(400/100)) + 1 = 3

    // Duplicate eventId must NOT double-award
    const dup = store.awardPoints({
      eventId: "ev-1",
      userId: "u1",
      uniqueId: "arfan_live",
      nickname: "Arfan",
      delta: 400,
      levelBase: 100,
    });
    assert.equal(dup.awarded, false);
    assert.equal(dup.viewer.points, 400);

    assert.equal(store.getViewerPointsByUniqueId("@ARFAN_LIVE")?.points, 400);
    assert.equal(store.spendPoints("u1", 500).reason, "insufficient_points");
    const spent = store.spendPoints("u1", 300, 100);
    assert.equal(spent.ok, true);
    assert.equal(spent.viewer?.points, 100);
    assert.equal(spent.viewer?.level, 2);
  });
});
