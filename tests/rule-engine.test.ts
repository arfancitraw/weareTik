import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { LiveEvent } from "../src/connectors/event-source.js";
import { RuleEngine, type RuleDefinition } from "../src/engine/rule-engine.js";
import { SqliteStore } from "../src/storage/sqlite.db.js";

function makeEvent(overrides: Partial<LiveEvent> = {}): LiveEvent {
  return {
    eventId: "evt-1",
    type: "chat",
    sessionId: "sess-test",
    timestamp: new Date().toISOString(),
    source: "simulate",
    user: { userId: "u1", uniqueId: "user_one", nickname: "User One" },
    payload: { comment: "hello world" },
    ...overrides,
  };
}

describe("RuleEngine & SqliteStore cooldown/counter helpers", () => {
  let store: SqliteStore;
  let nowMs: number;
  let engine: RuleEngine;

  beforeEach(() => {
    store = new SqliteStore(":memory:");
    store.createSession("sess-test", "simulate");
    nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    engine = new RuleEngine({
      cooldownStore: store,
      now: () => nowMs,
    });
  });

  afterEach(() => {
    store.close();
  });

  it("matches chat, like, follow, share triggers and ignores disabled rules", () => {
    const rules: RuleDefinition[] = [
      {
        id: "chat-hello",
        name: "Hello chat",
        enabled: true,
        trigger: { type: "chat", commentIncludes: "HELLO" },
        actions: [{ actionType: "alert_show", priority: "low" }],
      },
      {
        id: "chat-disabled",
        name: "Disabled rule",
        enabled: false,
        trigger: { type: "chat", commentStartsWith: "hello" },
        actions: [{ actionType: "sound_play" }],
      },
      {
        id: "like-burst",
        name: "Big like burst",
        enabled: true,
        trigger: { type: "like", minLikes: 10 },
        actions: [{ actionType: "goal_update", priority: "high" }],
      },
      {
        id: "follow-alert",
        name: "Follow",
        enabled: true,
        trigger: { type: "follow" },
        actions: [{ actionType: "alert_show" }],
      },
      {
        id: "share-alert",
        name: "Share",
        enabled: true,
        trigger: { type: "share" },
        actions: [{ actionType: "alert_show" }],
      },
    ];
    engine.setRules(rules);

    const chatRes = engine.evaluate(makeEvent({ eventId: "c1" }));
    assert.equal(chatRes.jobs.length, 1);
    assert.equal(chatRes.jobs[0]?.ruleId, "chat-hello");
    assert.equal(chatRes.jobs[0]?.priority, "low");

    const smallLikeRes = engine.evaluate(
      makeEvent({ eventId: "l1", type: "like", payload: { likeCount: 5 } }),
    );
    assert.equal(smallLikeRes.jobs.length, 0);
    assert.equal(smallLikeRes.progressUpdates.length, 1);

    const bigLikeRes = engine.evaluate(
      makeEvent({ eventId: "l2", type: "like", payload: { likeCount: 15 } }),
    );
    assert.equal(bigLikeRes.jobs.length, 1);
    assert.equal(bigLikeRes.jobs[0]?.ruleId, "like-burst");

    assert.equal(
      engine.evaluate(makeEvent({ eventId: "f1", type: "follow", payload: {} })).jobs.length,
      1,
    );
    assert.equal(
      engine.evaluate(makeEvent({ eventId: "s1", type: "share", payload: {} })).jobs.length,
      1,
    );
  });

  it("deduplicates repeated eventId and respects bounded eviction", () => {
    const boundedEngine = new RuleEngine({
      cooldownStore: store,
      now: () => nowMs,
      maxSeenEventIds: 2,
      rules: [
        {
          id: "r1",
          name: "Any chat",
          enabled: true,
          trigger: { type: "chat" },
          actions: [{ actionType: "alert_show" }],
        },
      ],
    });

    const first = boundedEngine.evaluate(makeEvent({ eventId: "dup-1" }));
    assert.equal(first.duplicate, false);
    assert.equal(first.jobs.length, 1);

    const second = boundedEngine.evaluate(makeEvent({ eventId: "dup-1" }));
    assert.equal(second.duplicate, true);
    assert.equal(second.skippedReason, "duplicate_event_id");
    assert.equal(second.jobs.length, 0);

    // Fill past maxSeenEventIds=2 so dup-1 is evicted
    boundedEngine.evaluate(makeEvent({ eventId: "dup-2" }));
    boundedEngine.evaluate(makeEvent({ eventId: "dup-3" }));
    const afterEvict = boundedEngine.evaluate(makeEvent({ eventId: "dup-1" }));
    assert.equal(afterEvict.duplicate, false);
    assert.equal(afterEvict.jobs.length, 1);
  });

  it("enforces DEC-005 gift streak & coin threshold semantics", () => {
    engine.setRules([
      {
        id: "gift-threshold",
        name: "5+ diamond gift",
        enabled: true,
        trigger: { type: "gift", giftId: "5655", minDiamonds: 5 },
        actions: [{ actionType: "sound_play", priority: "high" }],
      },
      {
        id: "gift-mid-streak",
        name: "Mid streak ticker",
        enabled: true,
        trigger: { type: "gift", onStreakEnd: false },
        actions: [{ actionType: "progress_tick", priority: "low" }],
      },
    ]);

    // repeatEnd: false -> emits progress update, triggers ONLY explicit onStreakEnd: false
    const mid = engine.evaluate(
      makeEvent({
        eventId: "g1",
        type: "gift",
        payload: {
          giftId: "5655",
          giftName: "Rose",
          diamondCount: 1,
          repeatCount: 3,
          repeatEnd: false,
        },
      }),
    );
    assert.equal(mid.progressUpdates.length, 1);
    assert.equal(mid.progressUpdates[0]?.type, "gift_streak_progress");
    assert.deepEqual(
      mid.jobs.map((j) => j.ruleId),
      ["gift-mid-streak"],
    );

    // repeatEnd: true, below minDiamonds (4 < 5)
    const below = engine.evaluate(
      makeEvent({
        eventId: "g2",
        type: "gift",
        payload: {
          giftId: "5655",
          giftName: "Rose",
          diamondCount: 1,
          repeatCount: 4,
          repeatEnd: true,
        },
      }),
    );
    assert.equal(below.jobs.length, 1);
    assert.equal(below.jobs[0]?.ruleId, "gift-mid-streak");

    // repeatEnd: true, meets minDiamonds (5 >= 5)
    const done = engine.evaluate(
      makeEvent({
        eventId: "g3",
        type: "gift",
        payload: {
          giftId: "5655",
          giftName: "Rose",
          diamondCount: 1,
          repeatCount: 5,
          repeatEnd: true,
        },
      }),
    );
    assert.ok(done.jobs.some((j) => j.ruleId === "gift-threshold"));
  });

  it("enforces DEC-006 global and per-user cooldowns persisted in SQLite", () => {
    engine.setRules([
      {
        id: "global-cd",
        name: "Global cooldown rule",
        enabled: true,
        trigger: { type: "follow" },
        cooldown: { globalMs: 5000 },
        actions: [{ actionType: "sound_play" }],
      },
      {
        id: "user-cd",
        name: "Per-user cooldown rule",
        enabled: true,
        trigger: { type: "chat" },
        cooldown: { perUserMs: 3000 },
        actions: [{ actionType: "tts_speak" }],
      },
    ]);

    // Global cooldown blocks a different user until expiry
    const f1 = engine.evaluate(
      makeEvent({ eventId: "f1", type: "follow", user: { userId: "u1", uniqueId: "a", nickname: "A" } }),
    );
    assert.equal(f1.jobs.length, 1);

    nowMs += 2000;
    const f2 = engine.evaluate(
      makeEvent({ eventId: "f2", type: "follow", user: { userId: "u2", uniqueId: "b", nickname: "B" } }),
    );
    assert.equal(f2.jobs.length, 0);
    assert.equal(f2.suppressedByCooldown.length, 1);
    assert.equal(f2.suppressedByCooldown[0]?.key, "rule:global-cd");
    // Suppressed call must not extend original expiry
    const storedExpiry = store.getCooldown("rule:global-cd");
    assert.equal(storedExpiry, nowMs + 3000);

    // Per-user cooldown blocks same user, allows different user
    const c1 = engine.evaluate(
      makeEvent({ eventId: "c1", type: "chat", user: { userId: "u1", uniqueId: "a", nickname: "A" } }),
    );
    assert.equal(c1.jobs.length, 1);
    const c2Same = engine.evaluate(
      makeEvent({ eventId: "c2", type: "chat", user: { userId: "u1", uniqueId: "a", nickname: "A" } }),
    );
    assert.equal(c2Same.jobs.length, 0);
    const c3Other = engine.evaluate(
      makeEvent({ eventId: "c3", type: "chat", user: { userId: "u2", uniqueId: "b", nickname: "B" } }),
    );
    assert.equal(c3Other.jobs.length, 1);

    // Advance past global cooldown expiry and prune
    nowMs += 4000;
    const pruned = store.pruneExpiredCooldowns(nowMs);
    assert.equal(pruned, 3);
    assert.equal(store.getCooldown("rule:global-cd"), null);

    const f3 = engine.evaluate(
      makeEvent({ eventId: "f3", type: "follow", user: { userId: "u2", uniqueId: "b", nickname: "B" } }),
    );
    assert.equal(f3.jobs.length, 1);
  });

  it("handles malformed payloads and invalid regex without throwing", () => {
    engine.setRules([
      {
        id: "bad-regex",
        name: "Bad regex rule",
        enabled: true,
        trigger: { type: "chat", commentRegex: "[unclosed" },
        actions: [{ actionType: "alert_show" }],
      },
      {
        id: "gift-safe",
        name: "Gift safe",
        enabled: true,
        trigger: { type: "gift", minDiamonds: 5 },
        actions: [{ actionType: "sound_play" }],
      },
    ]);

    const badEvent = { eventId: "", type: "chat", sessionId: "sess-test", payload: null } as unknown as LiveEvent;
    const badRes = engine.evaluate(badEvent);
    assert.equal(badRes.skippedReason, "invalid_event");
    assert.equal(badRes.jobs.length, 0);

    const badRegexRes = engine.evaluate(
      makeEvent({ eventId: "br1", type: "chat", payload: { comment: "test" } }),
    );
    assert.equal(badRegexRes.jobs.length, 0);

    const nanGiftRes = engine.evaluate(
      makeEvent({
        eventId: "ng1",
        type: "gift",
        payload: { diamondCount: Number.NaN, repeatCount: -3, repeatEnd: true },
      }),
    );
    assert.equal(nanGiftRes.jobs.length, 0);
  });

  it("computes accurate session counters from events_log", () => {
    store.insertEvent(makeEvent({ eventId: "e1", type: "like", payload: { likeCount: 12 } }));
    store.insertEvent(makeEvent({ eventId: "e2", type: "follow", payload: { followCount: 2 } }));
    store.insertEvent(makeEvent({ eventId: "e3", type: "share", payload: { shareCount: 1 } }));
    store.insertEvent(
      makeEvent({
        eventId: "e4",
        type: "gift",
        payload: { diamondCount: 10, repeatCount: 2, repeatEnd: false },
      }),
    );
    store.insertEvent(
      makeEvent({
        eventId: "e5",
        type: "gift",
        payload: { diamondCount: 10, repeatCount: 3, repeatEnd: true },
      }),
    );

    const counters = store.getSessionCounters("sess-test");
    assert.deepEqual(counters, {
      events: 5,
      likes: 12,
      follows: 2,
      shares: 1,
      diamonds: 30,
    });
  });
});
