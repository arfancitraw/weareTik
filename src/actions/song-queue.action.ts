import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ActionJob } from "../engine/rule-engine.js";

export interface SongQueueEntry {
  id: string;
  trackKey: string;
  title: string;
  artist?: string;
  requestedBy?: string;
  addedAt: string;
}

export interface SongQueueOptions {
  enabled?: boolean;
  storageFile?: string;
  maxSize?: number;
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

export class SongQueueActionHandler {
  private readonly enabled: boolean;
  private readonly storageFile: string;
  private readonly maxSize: number;
  private queue: SongQueueEntry[] = [];

  constructor(options: SongQueueOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.storageFile = path.resolve(options.storageFile ?? "./data/song-queue.json");
    this.maxSize = Math.max(1, options.maxSize ?? 50);
    this.reload();
  }

  reload(): void {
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
    const dir = path.dirname(this.storageFile);
    fs.mkdirSync(dir, { recursive: true });
    const tmpFile = `${this.storageFile}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(this.queue, null, 2), "utf8");
    fs.renameSync(tmpFile, this.storageFile);
  }

  list(): SongQueueEntry[] {
    return [...this.queue];
  }

  next(): SongQueueEntry | null {
    const entry = this.queue.shift() ?? null;
    if (entry) {
      this.persist();
    }
    return entry;
  }

  remove(id: string): boolean {
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    this.queue.splice(idx, 1);
    this.persist();
    return true;
  }

  clear(): number {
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

    const title = typeof job.payload.title === "string" ? job.payload.title.trim() : "";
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

    if (this.queue.some((item) => item.trackKey === trackKey)) {
      return { executed: false, reason: "duplicate_track" };
    }

    if (this.queue.length >= this.maxSize) {
      return { executed: false, reason: "queue_full" };
    }

    const entry: SongQueueEntry = {
      id: `song-${crypto.randomUUID()}`,
      trackKey,
      title,
      artist,
      requestedBy: job.userId,
      addedAt: new Date().toISOString(),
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
