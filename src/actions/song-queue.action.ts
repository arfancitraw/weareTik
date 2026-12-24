import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ActionJob } from "../engine/rule-engine.js";
import type { SongQueueRow, SongStatus } from "../storage/sqlite.db.js";

export interface SongQueueEntry {
  id: string;
  trackKey: string;
  title: string;
  artist?: string;
  requestedBy?: string;
  status?: SongStatus;
  addedAt: string;
}

export interface SongQueueStore {
  enqueueSong(entry: SongQueueRow): boolean;
  hasActiveSongKey(normalizedKey: string): boolean;
  countActiveSongs(): number;
  countPendingSongsByUser(requestedBy: string): number;
  listSongs(statuses?: readonly SongStatus[]): SongQueueRow[];
  skipSong(id: string): boolean;
  updateSongStatus(id: string, status: SongStatus): boolean;
  clearSongs(): number;
}

export interface SongQueueOptions {
  enabled?: boolean;
  storageFile?: string;
  sqliteStore?: SongQueueStore;
  maxSize?: number;
  perUserLimit?: number;
  now?: () => number;
}

export interface SongEnqueueResult {
  executed: boolean;
  entry?: SongQueueEntry;
  reason?: string;
}

function buildTrackKey(title: string, artist?: string, trackId?: string): string {
  if (trackId && trackId.trim().length > 0) {
    return `id:${trackId.trim().toLowerCase()}`;
  }
  const normTitle = title.trim().toLowerCase().replace(/\s+/g, " ");
  const normArtist = (artist ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return `${normTitle}::${normArtist}`;
}

function rowToEntry(row: SongQueueRow): SongQueueEntry {
  return {
    id: row.id,
    trackKey: row.normalizedKey,
    title: row.queryOrUrl,
    requestedBy: row.requestedBy ?? undefined,
    status: row.status,
    addedAt: new Date(row.createdAtMs).toISOString(),
  };
}

export class SongQueueActionHandler {
  private readonly enabled: boolean;
  private readonly storageFile: string;
  private readonly sqliteStore?: SongQueueStore;
  private readonly maxSize: number;
  private readonly perUserLimit: number;
  private readonly now: () => number;
  private queue: SongQueueEntry[] = [];

  constructor(options: SongQueueOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.storageFile = path.resolve(options.storageFile ?? "./data/song-queue.json");
    this.sqliteStore = options.sqliteStore;
    this.maxSize = Math.max(1, options.maxSize ?? 50);
    this.perUserLimit = Math.max(1, options.perUserLimit ?? 3);
    this.now = options.now ?? (() => Date.now());
    if (!this.sqliteStore) {
      this.reload();
    }
  }

  reload(): void {
    if (this.sqliteStore) return;
    if (!fs.existsSync(this.storageFile)) {
      this.queue = [];
      return;
    }

    try {
      const raw = fs.readFileSync(this.storageFile, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.queue = parsed.filter(
          (item): item is SongQueueEntry =>
            typeof item === "object" &&
            item !== null &&
            typeof item.id === "string" &&
            typeof item.trackKey === "string" &&
            typeof item.title === "string",
        );
      } else {
        this.queue = [];
      }
    } catch {
      console.warn(`[song-queue] Corrupted queue file "${this.storageFile}", resetting in memory.`);
      this.queue = [];
    }
  }

  private persist(): void {
    if (this.sqliteStore) return;
    const dir = path.dirname(this.storageFile);
    fs.mkdirSync(dir, { recursive: true });
    const tmpFile = `${this.storageFile}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(this.queue, null, 2), "utf8");
    fs.renameSync(tmpFile, this.storageFile);
  }

  list(statuses?: readonly SongStatus[]): SongQueueEntry[] {
    if (this.sqliteStore) {
      return this.sqliteStore.listSongs(statuses).map(rowToEntry);
    }
    if (!statuses || statuses.length === 0) return [...this.queue];
    return this.queue.filter((item) => statuses.includes(item.status ?? "pending"));
  }

  next(): SongQueueEntry | null {
    if (this.sqliteStore) {
      const pending = this.sqliteStore.listSongs(["pending"]);
      const first = pending[0];
      if (!first) return null;
      this.sqliteStore.updateSongStatus(first.id, "playing");
      return rowToEntry({ ...first, status: "playing" });
    }
    const entry = this.queue.shift() ?? null;
    if (entry) {
      this.persist();
    }
    return entry;
  }

  skip(id: string): boolean {
    if (this.sqliteStore) {
      return this.sqliteStore.skipSong(id);
    }
    return this.remove(id);
  }

  remove(id: string): boolean {
    if (this.sqliteStore) {
      return this.sqliteStore.skipSong(id);
    }
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    this.queue.splice(idx, 1);
    this.persist();
    return true;
  }

  clear(): number {
    if (this.sqliteStore) {
      return this.sqliteStore.clearSongs();
    }
    const count = this.queue.length;
    this.queue = [];
    this.persist();
    return count;
  }

  handle(job: ActionJob): SongEnqueueResult {
    if (job.actionType !== "song_enqueue") {
      return { executed: false, reason: "ignored_action_type" };
    }
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const rawTitle =
      typeof job.payload.title === "string"
        ? job.payload.title
        : typeof job.payload.queryOrUrl === "string"
          ? job.payload.queryOrUrl
          : "";
    const title = rawTitle.trim();
    if (!title) {
      return { executed: false, reason: "missing_title" };
    }

    const artist =
      typeof job.payload.artist === "string" && job.payload.artist.trim().length > 0
        ? job.payload.artist.trim()
        : undefined;
    const trackId =
      typeof job.payload.trackId === "string" ? job.payload.trackId : undefined;
    const trackKey = buildTrackKey(title, artist, trackId);
    const id = `song-${crypto.randomUUID()}`;
    const nowMs = this.now();

    if (this.sqliteStore) {
      if (this.sqliteStore.hasActiveSongKey(trackKey)) {
        return { executed: false, reason: "duplicate_track" };
      }
      if (this.sqliteStore.countActiveSongs() >= this.maxSize) {
        return { executed: false, reason: "queue_full" };
      }
      if (job.userId && this.sqliteStore.countPendingSongsByUser(job.userId) >= this.perUserLimit) {
        return { executed: false, reason: "user_limit_reached" };
      }

      const row: SongQueueRow = {
        id,
        eventId: job.eventId || null,
        requestedBy: job.userId ?? null,
        queryOrUrl: title,
        normalizedKey: trackKey,
        status: "pending",
        createdAtMs: nowMs,
      };
      const inserted = this.sqliteStore.enqueueSong(row);
      if (!inserted) {
        return { executed: false, reason: "duplicate_event_id" };
      }
      return { executed: true, entry: rowToEntry(row) };
    }

    if (this.queue.some((item) => item.trackKey === trackKey)) {
      return { executed: false, reason: "duplicate_track" };
    }
    if (this.queue.length >= this.maxSize) {
      return { executed: false, reason: "queue_full" };
    }
    if (
      job.userId &&
      this.queue.filter((item) => item.requestedBy === job.userId).length >= this.perUserLimit
    ) {
      return { executed: false, reason: "user_limit_reached" };
    }

    const entry: SongQueueEntry = {
      id,
      trackKey,
      title,
      artist,
      requestedBy: job.userId,
      status: "pending",
      addedAt: new Date(nowMs).toISOString(),
    };

    try {
      this.queue.push(entry);
      this.persist();
      return { executed: true, entry };
    } catch (err) {
      this.queue.pop();
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[song-queue] Failed to persist queue: ${msg}`);
      return { executed: false, reason: "storage_error" };
    }
  }
}

export function executeSongEnqueueAction(
  job: ActionJob,
  deps: SongQueueOptions = {},
): SongEnqueueResult {
  return new SongQueueActionHandler(deps).handle(job);
}
