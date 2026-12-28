import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import {
  isLiveEventType,
  type ConnectionState,
  type EventSourceMode,
  type LiveEvent,
  type LiveEventUser,
} from "../connectors/event-source.js";

const MAX_BODY_BYTES = 64 * 1024;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
};

export interface LocalHttpServerOptions {
  host: string;
  port: number;
  sessionId: string;
  sourceMode: EventSourceMode;
  publicDir: string;
  startedAtMs: number;
  getConnectionState: () => ConnectionState;
  getWsClientCount: () => number;
  onSimulateEvent: (event: LiveEvent) => void;
  getSessionSummary?: () => Record<string, unknown> | null;
  onConnectorStart?: (
    username?: string,
  ) => Promise<{ started: boolean; username?: string; status?: string; reason?: string }>;
  onConnectorStop?: () => Promise<{ stopped: boolean; status?: string }>;
  onPresetsList?: () => { enabled: boolean; activePreset: string; presets: string[] };
  onPresetActivate?: (
    name: string,
  ) => Promise<{ activated: boolean; activePreset: string; errors?: string[] }>;
  onPresetImport?: (
    preset: unknown,
    overwrite?: boolean,
  ) => { imported: boolean; name?: string; errors?: string[] };
  onPresetExport?: (
    name: string,
  ) => { ok: true; preset: Record<string, unknown> } | { ok: false; status: 400 | 403 | 404; error: string };
  onPointsList?: (limit?: number) => unknown[];
  onPointsGet?: (uniqueId: string) => Record<string, unknown> | null;
  onSongsList?: () => unknown[];
  onSongSkip?: (id: string) => boolean;
  onSongsClear?: () => number;
  getQueueStats?: () => Record<string, unknown>;
  onQueuePause?: () => Record<string, unknown>;
  onQueueResume?: () => Record<string, unknown>;
  onQueueClear?: () => { cleared: number };
  getConfigStatus?: () => Record<string, unknown>;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request payload exceeds 64 KB limit");
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        req.destroy();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (totalBytes === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });

    req.on("error", reject);
  });
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseUser(value: unknown): LiveEventUser | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  const userId = typeof obj.userId === "string" ? obj.userId : "";
  const uniqueId = typeof obj.uniqueId === "string" ? obj.uniqueId : "";
  const nickname = typeof obj.nickname === "string" ? obj.nickname : uniqueId;
  if (!userId && !uniqueId && !nickname) return undefined;
  return {
    userId: userId || uniqueId,
    uniqueId: uniqueId || userId,
    nickname: nickname || uniqueId || userId,
  };
}

export class LocalHttpServer {
  readonly server: http.Server;

  constructor(private readonly options: LocalHttpServerOptions) {
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.options.port, this.options.host, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const rawUrl = req.url ?? "/";
    let pathname = "/";
    try {
      pathname = decodeURIComponent(
        new URL(rawUrl, `http://${this.options.host}:${this.options.port}`).pathname,
      );
    } catch {
      sendJson(res, 400, { error: "Invalid URL" });
      return;
    }

    if (method === "GET" && pathname === "/") {
      res.writeHead(302, { Location: "/dashboard" });
      res.end();
      return;
    }

    if (method === "GET" && (pathname === "/dashboard" || pathname === "/dashboard/")) {
      this.serveStaticFile(rawUrl, "/dashboard/index.html", res);
      return;
    }

    if (method === "GET" && pathname === "/api/config/status") {
      if (!this.options.getConfigStatus) {
        sendJson(res, 501, { error: "Config status is not configured" });
        return;
      }
      sendJson(res, 200, this.options.getConfigStatus());
      return;
    }

    if (method === "GET" && pathname === "/api/assets") {
      const assetsDir = path.resolve(this.options.publicDir, "assets");
      const files: string[] = [];
      if (fs.existsSync(assetsDir)) {
        for (const entry of fs.readdirSync(assetsDir, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const ext = path.extname(entry.name).toLowerCase();
          if (ext === ".mp3" || ext === ".wav") {
            files.push(entry.name);
          }
        }
      }
      sendJson(res, 200, { assets: files.sort() });
      return;
    }

    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        status: "ok",
        uptimeSec: Math.round((Date.now() - this.options.startedAtMs) / 1000),
        sourceMode: this.options.sourceMode,
        connectionState: this.options.getConnectionState(),
        sessionId: this.options.sessionId,
        wsClients: this.options.getWsClientCount(),
      });
      return;
    }

    if (method === "GET" && pathname === "/api/session") {
      const summary = this.options.getSessionSummary?.();
      sendJson(
        res,
        200,
        summary ?? {
          sessionId: this.options.sessionId,
          sourceMode: this.options.sourceMode,
          connectionState: this.options.getConnectionState(),
          uptimeSec: Math.round((Date.now() - this.options.startedAtMs) / 1000),
          wsClients: this.options.getWsClientCount(),
        },
      );
      return;
    }

    if (method === "POST" && pathname === "/api/connector/start") {
      await this.handleConnectorStart(req, res);
      return;
    }

    if (method === "POST" && pathname === "/api/connector/stop") {
      await this.handleConnectorStop(res);
      return;
    }

    if (method === "GET" && pathname === "/api/presets") {
      if (!this.options.onPresetsList) {
        sendJson(res, 501, { error: "Presets feature is not configured" });
        return;
      }
      const result = this.options.onPresetsList();
      if (!result.enabled) {
        sendJson(res, 403, { error: "Presets feature is disabled" });
        return;
      }
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/api/presets/activate") {
      await this.handlePresetActivate(req, res);
      return;
    }

    if (method === "POST" && pathname === "/api/presets/import") {
      await this.handlePresetImport(req, res);
      return;
    }

    if (method === "GET" && pathname.startsWith("/api/presets/") && pathname.endsWith("/export")) {
      this.handlePresetExport(pathname, res);
      return;
    }

    if (method === "GET" && pathname === "/api/points") {
      if (!this.options.onPointsList) {
        sendJson(res, 501, { error: "Points feature is not configured" });
        return;
      }
      const urlObj = new URL(rawUrl, `http://${this.options.host}:${this.options.port}`);
      const limitParam = urlObj.searchParams.get("limit");
      const limit = limitParam ? Number.parseInt(limitParam, 10) : undefined;
      sendJson(res, 200, { viewers: this.options.onPointsList(Number.isFinite(limit) ? limit : undefined) });
      return;
    }

    if (method === "GET" && pathname.startsWith("/api/points/")) {
      if (!this.options.onPointsGet) {
        sendJson(res, 501, { error: "Points feature is not configured" });
        return;
      }
      const uniqueId = pathname.slice("/api/points/".length).trim();
      const viewer = this.options.onPointsGet(uniqueId);
      if (!viewer) {
        sendJson(res, 404, { error: "Viewer not found" });
        return;
      }
      sendJson(res, 200, viewer);
      return;
    }

    if (method === "GET" && pathname === "/api/songs") {
      if (!this.options.onSongsList) {
        sendJson(res, 501, { error: "Song queue is not configured" });
        return;
      }
      sendJson(res, 200, { songs: this.options.onSongsList() });
      return;
    }

    if (method === "POST" && pathname.startsWith("/api/songs/") && pathname.endsWith("/skip")) {
      if (!this.options.onSongSkip) {
        sendJson(res, 501, { error: "Song queue is not configured" });
        return;
      }
      const id = pathname.slice("/api/songs/".length, pathname.length - "/skip".length).trim();
      if (!id || !this.options.onSongSkip(id)) {
        sendJson(res, 404, { error: "Song not found" });
        return;
      }
      sendJson(res, 200, { skipped: true, id });
      return;
    }

    if (method === "DELETE" && pathname === "/api/songs") {
      if (!this.options.onSongsClear) {
        sendJson(res, 501, { error: "Song queue is not configured" });
        return;
      }
      sendJson(res, 200, { cleared: this.options.onSongsClear() });
      return;
    }

    if (method === "GET" && pathname === "/api/queue") {
      if (!this.options.getQueueStats) {
        sendJson(res, 501, { error: "ActionQueue is not configured" });
        return;
      }
      sendJson(res, 200, this.options.getQueueStats());
      return;
    }

    if (method === "POST" && pathname === "/api/queue/pause") {
      if (!this.options.onQueuePause) {
        sendJson(res, 501, { error: "ActionQueue is not configured" });
        return;
      }
      sendJson(res, 200, this.options.onQueuePause());
      return;
    }

    if (method === "POST" && pathname === "/api/queue/resume") {
      if (!this.options.onQueueResume) {
        sendJson(res, 501, { error: "ActionQueue is not configured" });
        return;
      }
      sendJson(res, 200, this.options.onQueueResume());
      return;
    }

    if (method === "POST" && pathname === "/api/queue/clear") {
      if (!this.options.onQueueClear) {
        sendJson(res, 501, { error: "ActionQueue is not configured" });
        return;
      }
      sendJson(res, 200, this.options.onQueueClear());
      return;
    }

    if (method === "POST" && pathname === "/api/simulate") {
      await this.handleSimulate(req, res);
      return;
    }

    if (
      method === "GET" &&
      (pathname.startsWith("/overlays/") ||
        pathname.startsWith("/assets/") ||
        pathname.startsWith("/dashboard/"))
    ) {
      this.serveStaticFile(rawUrl, pathname, res);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  }

  private async handleSimulate(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      sendJson(res, 400, { error: "Invalid JSON payload" });
      return;
    }

    const body = asObject(rawBody);
    if (!isLiveEventType(body.type)) {
      sendJson(res, 400, { error: "Missing or invalid event type" });
      return;
    }

    const eventId =
      typeof body.eventId === "string" && body.eventId.trim().length > 0
        ? body.eventId.trim()
        : `sim-${crypto.randomUUID()}`;

    const event: LiveEvent = {
      eventId,
      type: body.type,
      sessionId: this.options.sessionId,
      timestamp:
        typeof body.timestamp === "string" && body.timestamp.trim().length > 0
          ? body.timestamp.trim()
          : new Date().toISOString(),
      source: "simulate",
      user: parseUser(body.user),
      payload: asObject(body.payload),
    };

    this.options.onSimulateEvent(event);
    sendJson(res, 202, { accepted: true, eventId: event.eventId });
  }

  private async handleConnectorStart(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!this.options.onConnectorStart) {
      sendJson(res, 501, { error: "Connector control is not configured" });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      sendJson(res, 400, { error: "Invalid JSON payload" });
      return;
    }

    const body = asObject(rawBody);
    const username =
      typeof body.username === "string" && body.username.trim().length > 0
        ? body.username.trim()
        : undefined;

    try {
      const result = await this.options.onConnectorStart(username);
      sendJson(res, result.started ? 200 : 400, result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { started: false, error: message });
    }
  }

  private async handleConnectorStop(res: ServerResponse): Promise<void> {
    if (!this.options.onConnectorStop) {
      sendJson(res, 501, { error: "Connector control is not configured" });
      return;
    }

    try {
      const result = await this.options.onConnectorStop();
      sendJson(res, 200, result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { stopped: false, error: message });
    }
  }

  private async handlePresetActivate(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!this.options.onPresetActivate) {
      sendJson(res, 501, { error: "Presets feature is not configured" });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      sendJson(res, 400, { error: "Invalid JSON payload" });
      return;
    }

    const body = asObject(rawBody);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      sendJson(res, 400, { error: "Missing preset name" });
      return;
    }

    const result = await this.options.onPresetActivate(name);
    if (!result.activated) {
      const status = result.errors?.includes("presets_disabled") ? 403 : 400;
      sendJson(res, status, result);
      return;
    }
    sendJson(res, 200, result);
  }

  private async handlePresetImport(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!this.options.onPresetImport) {
      sendJson(res, 501, { error: "Presets feature is not configured" });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      sendJson(res, 400, { error: "Invalid JSON payload" });
      return;
    }

    const body = asObject(rawBody);
    const presetPayload = body.preset ?? body;
    const overwrite = body.overwrite === true;

    const result = this.options.onPresetImport(presetPayload, overwrite);
    if (!result.imported) {
      const status = result.errors?.includes("presets_disabled") ? 403 : 400;
      sendJson(res, status, result);
      return;
    }
    sendJson(res, 201, result);
  }

  private handlePresetExport(pathname: string, res: ServerResponse): void {
    if (!this.options.onPresetExport) {
      sendJson(res, 501, { error: "Presets feature is not configured" });
      return;
    }

    const prefix = "/api/presets/";
    const suffix = "/export";
    const name = pathname.slice(prefix.length, pathname.length - suffix.length);
    if (!name) {
      sendJson(res, 400, { error: "Missing preset name" });
      return;
    }

    const result = this.options.onPresetExport(name);
    if (!result.ok) {
      sendJson(res, result.status, { error: result.error });
      return;
    }
    sendJson(res, 200, result.preset);
  }

  private serveStaticFile(
    rawUrl: string,
    decodedPathname: string,
    res: ServerResponse,
  ): void {
    const rawPathPart = rawUrl.split("?")[0] ?? "/";
    if (decodedPathname.includes("..") || rawPathPart.includes("..")) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }

    const relativePath = decodedPathname.replace(/^\/+/, "");
    const resolvedRoot = path.resolve(this.options.publicDir);
    const resolvedTarget = path.resolve(resolvedRoot, relativePath);

    if (
      !resolvedTarget.startsWith(resolvedRoot + path.sep) &&
      resolvedTarget !== resolvedRoot
    ) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }

    if (!fs.existsSync(resolvedTarget) || fs.statSync(resolvedTarget).isDirectory()) {
      sendJson(res, 404, { error: "File not found" });
      return;
    }

    const ext = path.extname(resolvedTarget).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    const content = fs.readFileSync(resolvedTarget);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": content.length,
      "Cache-Control": "no-store",
    });
    res.end(content);
  }
}
