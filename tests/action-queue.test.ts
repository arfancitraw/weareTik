import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ActionQueue } from "../src/engine/action-queue.js";
import type { ActionJob, ActionPriority } from "../src/engine/rule-engine.js";

function makeJob(id: string, priority: ActionPriority = "normal"): ActionJob {
  return {
    jobId: id,
    ruleId: "rule-test",
    eventId: `evt-${id}`,
    sessionId: "sess-test",
    actionType: "sound_play",
    priority,
    enqueuedAt: Date.now(),
    payload: {},
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("ActionQueue", () => {
  it("executes equal-priority jobs strictly FIFO with concurrency = 1", async () => {
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;

    const queue = new ActionQueue({
      handler: async (job) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(`start:${job.jobId}`);
        await sleep(job.jobId === "1" ? 25 : 5);
        order.push(`end:${job.jobId}`);
        active -= 1;
      },
    });

    queue.enqueue(makeJob("1"));
    queue.enqueue(makeJob("2"));
    queue.enqueue(makeJob("3"));
    await queue.drain();

    assert.equal(maxActive, 1);
    assert.deepEqual(order, [
      "start:1",
      "end:1",
      "start:2",
      "end:2",
      "start:3",
      "end:3",
    ]);
    assert.equal(queue.getStats().completed, 3);
  });

  it("orders jobs by priority tier and keeps FIFO within each tier", async () => {
    const executed: string[] = [];
    const queue = new ActionQueue({
      handler: async (job) => {
        executed.push(job.jobId);
      },
    });

    queue.pause();
    queue.enqueue(makeJob("low-1", "low"));
    queue.enqueue(makeJob("norm-1", "normal"));
    queue.enqueue(makeJob("high-1", "high"));
    queue.enqueue(makeJob("crit-1", "critical"));
    queue.enqueue(makeJob("high-2", "high"));
    queue.enqueue(makeJob("norm-2", "normal"));
    queue.enqueue(makeJob("crit-2", "critical"));
    queue.resume();

    await queue.drain();
    assert.deepEqual(executed, [
      "crit-1",
      "crit-2",
      "high-1",
      "high-2",
      "norm-1",
      "norm-2",
      "low-1",
    ]);
  });

  it("handles burst load without overlap or dropped jobs", async () => {
    let completed = 0;
    let active = 0;
    let maxActive = 0;

    const queue = new ActionQueue({
      handler: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await Promise.resolve();
        completed += 1;
        active -= 1;
      },
    });

    for (let i = 0; i < 50; i += 1) {
      assert.equal(queue.enqueue(makeJob(`burst-${i}`)), true);
    }
    await queue.drain();

    assert.equal(completed, 50);
    assert.equal(maxActive, 1);
    assert.equal(queue.getStats().dropped, 0);
  });

  it("enforces overflow policies (drop_newest and drop_oldest_low)", async () => {
    const droppedNewest: string[] = [];
    const newestQueue = new ActionQueue({
      maxSize: 2,
      overflowPolicy: "drop_newest",
      handler: async () => {},
      onDrop: (job) => droppedNewest.push(job.jobId),
    });
    newestQueue.pause();
    assert.equal(newestQueue.enqueue(makeJob("a")), true);
    assert.equal(newestQueue.enqueue(makeJob("b")), true);
    assert.equal(newestQueue.enqueue(makeJob("c")), false);
    assert.deepEqual(droppedNewest, ["c"]);
    assert.equal(newestQueue.getStats().dropped, 1);

    const droppedOldest: string[] = [];
    const executedOldest: string[] = [];
    const oldestQueue = new ActionQueue({
      maxSize: 2,
      overflowPolicy: "drop_oldest_low",
      handler: async (job) => {
        executedOldest.push(job.jobId);
      },
      onDrop: (job) => droppedOldest.push(job.jobId),
    });
    oldestQueue.pause();
    oldestQueue.enqueue(makeJob("low-1", "low"));
    oldestQueue.enqueue(makeJob("high-1", "high"));
    oldestQueue.enqueue(makeJob("crit-1", "critical"));
    oldestQueue.resume();
    await oldestQueue.drain();

    assert.deepEqual(droppedOldest, ["low-1"]);
    assert.deepEqual(executedOldest, ["crit-1", "high-1"]);
  });

  it("supports pause(), resume(), and clear() cleanly", async () => {
    const executed: string[] = [];
    const queue = new ActionQueue({
      handler: async (job) => {
        executed.push(job.jobId);
      },
    });

    queue.pause();
    queue.enqueue(makeJob("1"));
    queue.enqueue(makeJob("2"));
    await sleep(20);
    assert.equal(executed.length, 0);

    const cleared = queue.clear();
    assert.equal(cleared, 2);
    assert.equal(queue.getStats().pending, 0);

    queue.enqueue(makeJob("3"));
    queue.resume();
    await queue.drain();
    assert.deepEqual(executed, ["3"]);
  });

  it("isolates synchronous and async handler errors without deadlocking", async () => {
    const executed: string[] = [];
    const errors: string[] = [];

    const queue = new ActionQueue({
      handler: async (job) => {
        if (job.jobId === "sync-err") {
          throw new Error("sync boom");
        }
        if (job.jobId === "async-err") {
          await sleep(5);
          throw new Error("async boom");
        }
        executed.push(job.jobId);
      },
      onError: (_err, job) => {
        errors.push(job.jobId);
      },
    });

    queue.enqueue(makeJob("sync-err"));
    queue.enqueue(makeJob("ok-1"));
    queue.enqueue(makeJob("async-err"));
    queue.enqueue(makeJob("ok-2"));
    await queue.drain();

    assert.deepEqual(errors, ["sync-err", "async-err"]);
    assert.deepEqual(executed, ["ok-1", "ok-2"]);
    assert.equal(queue.getStats().failed, 2);
    assert.equal(queue.getStats().completed, 2);
  });

  it("times out hung jobs when jobTimeoutMs is configured", async () => {
    const executed: string[] = [];
    const timedOut: string[] = [];

    const queue = new ActionQueue({
      jobTimeoutMs: 30,
      handler: async (job) => {
        if (job.jobId === "hung") {
          await sleep(200);
        }
        executed.push(job.jobId);
      },
      onError: (_err, job) => {
        timedOut.push(job.jobId);
      },
    });

    queue.enqueue(makeJob("hung"));
    queue.enqueue(makeJob("after-hung"));
    await queue.drain();

    assert.deepEqual(timedOut, ["hung"]);
    assert.ok(executed.includes("after-hung"));
    assert.equal(queue.getStats().failed, 1);
  });
});
