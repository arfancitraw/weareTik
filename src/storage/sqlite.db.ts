import { DatabaseSync } from "node:sqlite";
import type { LiveEvent } from "../connectors/event-source.js";

export interface GiftCacheEntry {
  giftId: string;
  name: string;
  diamondCount: number;
  iconPath?: string;
}

export interface SessionCounters {
  events: number;
  likes: number;
  follows: number;
  shares: number;
  diamonds: number;
}

export interface SessionSummary {
  id: string;
  source: string;
  startedAt: string;
  endedAt: string | null;
  counters: SessionCounters;
}

export class SqliteStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      BEGIN;

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        metadata_json TEXT
      );

      CREATE TABLE IF NOT EXISTS events_log (
        event_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        source TEXT NOT NULL,
        user_id TEXT,
        unique_id TEXT,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );

      CREATE INDEX IF NOT EXISTS idx_events_log_session_time
        ON events_log (session_id, created_at);

      CREATE TABLE IF NOT EXISTS gift_cache (
        gift_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        diamond_count INTEGER NOT NULL DEFAULT 0,
        icon_path TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cooldowns (
        cooldown_key TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      COMMIT;
    `);
  }

  createSession(
    sessionId: string,
    source: string,
    metadata: Record<string, unknown> = {},
  ): void {
    const stmt = this.db.prepare(`
      INSERT INTO sessions (id, source, started_at, metadata_json)
      VALUES (?, ?, ?, ?)
    `);
    stmt.run(
      sessionId,
      source,
      new Date().toISOString(),
      JSON.stringify(metadata),
    );
  }

  endSession(sessionId: string): void {
    if (this.closed) return;
    const stmt = this.db.prepare(`
      UPDATE sessions
      SET ended_at = ?
      WHERE id = ? AND ended_at IS NULL
    `);
    stmt.run(new Date().toISOString(), sessionId);
  }

  insertEvent(event: LiveEvent): boolean {
    if (this.closed) return false;
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO events_log (
        event_id,
        session_id,
        type,
        source,
        user_id,
        unique_id,
        payload_json,
        created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      event.eventId,
      event.sessionId,
      event.type,
      event.source,
      event.user?.userId ?? null,
      event.user?.uniqueId ?? null,
      JSON.stringify(event.payload),
      event.timestamp,
    );
    return result.changes > 0;
  }

  upsertGiftCache(entry: GiftCacheEntry): void {
    if (this.closed) return;
    const stmt = this.db.prepare(`
      INSERT INTO gift_cache (gift_id, name, diamond_count, icon_path, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(gift_id) DO UPDATE SET
        name = excluded.name,
        diamond_count = excluded.diamond_count,
        icon_path = excluded.icon_path,
        updated_at = excluded.updated_at
    `);
    stmt.run(
      entry.giftId,
      entry.name,
      entry.diamondCount,
      entry.iconPath ?? null,
      new Date().toISOString(),
    );
  }

  getGiftCache(giftId: string): GiftCacheEntry | null {
    if (this.closed) return null;
    const stmt = this.db.prepare(`
      SELECT gift_id, name, diamond_count, icon_path
      FROM gift_cache
      WHERE gift_id = ?
    `);
    const row = stmt.get(giftId) as
      | { gift_id?: string; name?: string; diamond_count?: number; icon_path?: string | null }
      | undefined;
    if (!row?.gift_id || !row.name) return null;
    return {
      giftId: row.gift_id,
      name: row.name,
      diamondCount: Number(row.diamond_count ?? 0),
      iconPath: typeof row.icon_path === "string" ? row.icon_path : undefined,
    };
  }

  listGiftCache(): GiftCacheEntry[] {
    if (this.closed) return [];
    const stmt = this.db.prepare(`
      SELECT gift_id, name, diamond_count, icon_path
      FROM gift_cache
      ORDER BY gift_id ASC
    `);
    const rows = stmt.all() as Array<{
      gift_id?: string;
      name?: string;
      diamond_count?: number;
      icon_path?: string | null;
    }>;
    return rows
      .filter((row): row is { gift_id: string; name: string; diamond_count?: number; icon_path?: string | null } =>
        typeof row.gift_id === "string" && typeof row.name === "string",
      )
      .map((row) => ({
        giftId: row.gift_id,
        name: row.name,
        diamondCount: Number(row.diamond_count ?? 0),
        iconPath: typeof row.icon_path === "string" ? row.icon_path : undefined,
      }));
  }

  getSessionSummary(sessionId: string): SessionSummary | null {
    if (this.closed) return null;
    const stmt = this.db.prepare(`
      SELECT id, source, started_at, ended_at
      FROM sessions
      WHERE id = ?
    `);
    const row = stmt.get(sessionId) as
      | { id?: string; source?: string; started_at?: string; ended_at?: string | null }
      | undefined;
    if (!row?.id || !row.source || !row.started_at) return null;
    return {
      id: row.id,
      source: row.source,
      startedAt: row.started_at,
      endedAt: typeof row.ended_at === "string" ? row.ended_at : null,
      counters: this.getSessionCounters(sessionId),
    };
  }

  countEventsForSession(sessionId: string): number {
    const stmt = this.db.prepare(
      "SELECT COUNT(*) AS count FROM events_log WHERE session_id = ?",
    );
    const row = stmt.get(sessionId) as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  getCooldown(key: string): number | null {
    if (this.closed) return null;
    const stmt = this.db.prepare(
      "SELECT expires_at FROM cooldowns WHERE cooldown_key = ?",
    );
    const row = stmt.get(key) as { expires_at?: string } | undefined;
    if (!row?.expires_at) return null;
    const parsed = Date.parse(row.expires_at);
    return Number.isFinite(parsed) ? parsed : null;
  }

  setCooldown(key: string, expiresAtMs: number): void {
    if (this.closed) return;
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(expiresAtMs).toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO cooldowns (cooldown_key, expires_at, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(cooldown_key) DO UPDATE SET
        expires_at = excluded.expires_at,
        updated_at = excluded.updated_at
    `);
    stmt.run(key, expiresIso, nowIso);
  }

  deleteCooldown(key: string): boolean {
    if (this.closed) return false;
    const stmt = this.db.prepare(
      "DELETE FROM cooldowns WHERE cooldown_key = ?",
    );
    const result = stmt.run(key);
    return result.changes > 0;
  }

  pruneExpiredCooldowns(nowMs: number = Date.now()): number {
    if (this.closed) return 0;
    const nowIso = new Date(nowMs).toISOString();
    const stmt = this.db.prepare(
      "DELETE FROM cooldowns WHERE expires_at <= ?",
    );
    const result = stmt.run(nowIso);
    return Number(result.changes);
  }

  getSessionCounters(sessionId: string): SessionCounters {
    const counters: SessionCounters = {
      events: 0,
      likes: 0,
      follows: 0,
      shares: 0,
      diamonds: 0,
    };
    if (this.closed) return counters;

    const stmt = this.db.prepare(
      "SELECT type, payload_json FROM events_log WHERE session_id = ?",
    );
    const rows = stmt.all(sessionId) as Array<{
      type?: string;
      payload_json?: string;
    }>;

    for (const row of rows) {
      counters.events += 1;
      let payload: Record<string, unknown> = {};
      if (typeof row.payload_json === "string") {
        try {
          const parsed = JSON.parse(row.payload_json);
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            payload = parsed as Record<string, unknown>;
          }
        } catch {
          continue;
        }
      }

      if (row.type === "like") {
        const count = Number(payload.likeCount ?? 1);
        if (Number.isFinite(count) && count > 0) counters.likes += count;
      } else if (row.type === "follow") {
        const count = Number(payload.followCount ?? 1);
        if (Number.isFinite(count) && count > 0) counters.follows += count;
      } else if (row.type === "share") {
        const count = Number(payload.shareCount ?? 1);
        if (Number.isFinite(count) && count > 0) counters.shares += count;
      } else if (row.type === "gift") {
        const diamondCount = Number(payload.diamondCount ?? 0);
        const repeatCount = Number(payload.repeatCount ?? 1);
        const repeatEnd = payload.repeatEnd !== false;
        if (
          repeatEnd &&
          Number.isFinite(diamondCount) &&
          Number.isFinite(repeatCount) &&
          diamondCount > 0 &&
          repeatCount > 0
        ) {
          counters.diamonds += diamondCount * repeatCount;
        }
      }
    }

    return counters;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
