import { DatabaseSync } from "node:sqlite";
import type { LiveEvent } from "../connectors/event-source.js";

export interface GiftCacheEntry {
  giftId: string;
  name: string;
  diamondCount: number;
  iconPath?: string;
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

  countEventsForSession(sessionId: string): number {
    const stmt = this.db.prepare(
      "SELECT COUNT(*) AS count FROM events_log WHERE session_id = ?",
    );
    const row = stmt.get(sessionId) as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
