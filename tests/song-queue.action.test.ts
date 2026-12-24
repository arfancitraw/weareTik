import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  SongQueueActionHandler,
  executeSongEnqueueAction,
} from "../src/actions/song-queue.action.js";
import type { ActionJob } from "../src/engine/rule-engine.js";
import { LocalHttpServer } from "../src/server/http-server.js";
import { SqliteStore } from "../src/storage/sqlite.db.js";

function makeJob(
  overrides: Partial<ActionJob> = {},
  payload: Record<string, unknown> = {},
): ActionJob {
  return {
    jobId: "job-song-1",
    ruleId: "rule-song-1",
    eventId: `evt-${Math.random().toString(36).slice(2)}`,
    sessionId: "sess-song",
    actionType: "song_enqueue",
    priority: "normal",
    enqueuedAt: Date.now(),
    userId: "u1",
    payload,
    ...overrides,
  };
}

describe("SongQueueActionHandler & HTTP endpoints (Issue #09)", () => {
  let tmpDir: string;
  let dbPath: string;
  let store: SqliteStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wearetik-songs-"));
    dbPath = path.join(tmpDir, "test.sqlite");
    store = new SqliteStore(dbPath);
    store.createSession("sess-song", "replay");
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns no-op when disabled by default with zero DB mutations", () => {
    const res = executeSongEnqueueAction(
      makeJob({}, { title: "Lagu Test" }),
      { sqliteStore: store },
    );
    assert.equal(res.executed, false);
    assert.equal(res.reason, "feature_disabled");
    assert.equal(store.listSongs().length, 0);
  });

  it("enforces duplicate rejection, max queue cap, per-user cap, and persists across reopen", () => {
    const queue = new SongQueueActionHandler({
      enabled: true,
      sqliteStore: store,
      maxSize: 3,
      perUserLimit: 2,
    });

    const s1 = queue.handle(makeJob({ userId: "u1" }, { title: "Song One" }));
    assert.equal(s1.executed, true);
    assert.equal(
      queue.handle(makeJob({ userId: "u2" }, { title: "  song   one " })).reason,
      "duplicate_track",
    );
    assert.equal(queue.handle(makeJob({ userId: "u1" }, { title: "Song Two" })).executed, true);
    assert.equal(
      queue.handle(makeJob({ userId: "u1" }, { title: "Song Three" })).reason,
      "user_limit_reached",
    );
    assert.equal(queue.handle(makeJob({ userId: "u2" }, { title: "Song Three" })).executed, true);
    assert.equal(
      queue.handle(makeJob({ userId: "u3" }, { title: "Song Four" })).reason,
      "queue_full",
    );

    // Reopen SQLite DB to verify persistence across daemon restart
    store.close();
    store = new SqliteStore(dbPath);
    const reopened = new SongQueueActionHandler({
      enabled: true,
      sqliteStore: store,
      maxSize: 3,
      perUserLimit: 2,
    });
    assert.equal(reopened.list(["pending"]).length, 3);
    assert.equal(reopened.next()?.title, "Song One");
    assert.equal(reopened.list(["playing"]).length, 1);

    const songId = s1.entry?.id ?? "";
    assert.equal(reopened.skip(songId), true);
    assert.equal(reopened.list(["skipped"]).length, 1);
    assert.equal(reopened.clear(), 3);
    assert.equal(reopened.list().length, 0);
  });

  it("exposes /api/points and /api/songs local management routes", async () => {
    store.awardPoints({
      eventId: "p1",
      userId: "u1",
      uniqueId: "budi",
      nickname: "Budi",
      delta: 250,
    });

    const queue = new SongQueueActionHandler({
      enabled: true,
      sqliteStore: store,
      maxSize: 10,
      perUserLimit: 5,
    });
    const added = queue.handle(makeJob({ userId: "u1" }, { title: "Theme Song" }));

    const port = 3799;
    const server = new LocalHttpServer({
      host: "127.0.0.1",
      port,
      sessionId: "sess-song",
      sourceMode: "replay",
      publicDir: path.resolve("public"),
      startedAtMs: Date.now(),
      getConnectionState: () => "connected",
      getWsClientCount: () => 0,
      onSimulateEvent: () => {},
      onPointsList: (limit) => store.getTopViewers(limit),
      onPointsGet: (uniqueId) =>
        store.getViewerPointsByUniqueId(uniqueId) as unknown as Record<string, unknown> | null,
      onSongsList: () => queue.list(),
      onSongSkip: (id) => queue.skip(id),
      onSongsClear: () => queue.clear(),
    });
    await server.listen();

    try {
      const pointsRes = await fetch(`http://127.0.0.1:${port}/api/points?limit=5`);
      assert.equal(pointsRes.status, 200);
      const pointsJson = (await pointsRes.json()) as { viewers: Array<{ uniqueId: string }> };
      assert.equal(pointsJson.viewers[0]?.uniqueId, "budi");

      const viewerRes = await fetch(`http://127.0.0.1:${port}/api/points/budi`);
      assert.equal(viewerRes.status, 200);

      const songsRes = await fetch(`http://127.0.0.1:${port}/api/songs`);
      assert.equal(songsRes.status, 200);

      const skipRes = await fetch(
        `http://127.0.0.1:${port}/api/songs/${added.entry?.id}/skip`,
        { method: "POST" },
      );
      assert.equal(skipRes.status, 200);

      const clearRes = await fetch(`http://127.0.0.1:${port}/api/songs`, {
        method: "DELETE",
      });
      assert.equal(clearRes.status, 200);
    } finally {
      await server.close();
    }
  });
});
