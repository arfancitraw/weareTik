import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ActionJob } from "../engine/rule-engine.js";

const ALLOWED_EXTENSIONS = new Set([".mp3", ".wav"]);

export interface AudioPlayOptions {
  volume: number;
  timeoutMs?: number;
}

export interface AudioPlayer {
  play(filePath: string, options: AudioPlayOptions): Promise<void>;
}

export interface AudioActionResult {
  played: boolean;
  filePath?: string;
  reason?: string;
}

export interface AudioActionOptions {
  assetsDir?: string;
  player?: AudioPlayer;
  defaultVolume?: number;
  timeoutMs?: number;
}

export function resolveSafeAssetPath(
  assetsDir: string,
  requestedFile: string,
): { ok: true; filePath: string } | { ok: false; reason: string } {
  const trimmed = requestedFile.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty_filename" };
  }
  if (trimmed.includes("\0") || path.isAbsolute(trimmed)) {
    return { ok: false, reason: "invalid_path" };
  }

  const normalizedRoot = path.resolve(assetsDir);
  const resolved = path.resolve(normalizedRoot, trimmed);
  if (!resolved.startsWith(normalizedRoot + path.sep)) {
    return { ok: false, reason: "path_traversal_blocked" };
  }

  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return { ok: false, reason: `unsupported_extension:${ext || "none"}` };
  }

  return { ok: true, filePath: resolved };
}

function runFile(
  command: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: timeoutMs, windowsHide: true, env },
      (err) => {
        if (err) reject(err);
        else resolve();
      },
    );
  });
}

export class OsAudioPlayer implements AudioPlayer {
  async play(filePath: string, options: AudioPlayOptions): Promise<void> {
    const timeoutMs = options.timeoutMs ?? 15_000;
    const ext = path.extname(filePath).toLowerCase();

    if (process.platform === "win32") {
      if (ext === ".wav") {
        await runFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(New-Object Media.SoundPlayer $env:WEARETIK_AUDIO_PATH).PlaySync()",
          ],
          timeoutMs,
          { ...process.env, WEARETIK_AUDIO_PATH: filePath },
        );
        return;
      }
      await runFile(
        "ffplay",
        ["-nodisp", "-autoexit", "-loglevel", "quiet", filePath],
        timeoutMs,
      );
      return;
    }

    if (process.platform === "darwin") {
      await runFile(
        "afplay",
        ["-v", String(options.volume), filePath],
        timeoutMs,
      );
      return;
    }

    if (ext === ".wav") {
      try {
        await runFile("aplay", ["-q", filePath], timeoutMs);
        return;
      } catch {
        // Fallback to ffplay below
      }
    }
    await runFile(
      "ffplay",
      ["-nodisp", "-autoexit", "-loglevel", "quiet", filePath],
      timeoutMs,
    );
  }
}

export class AudioActionHandler {
  private readonly assetsDir: string;
  private readonly player: AudioPlayer;
  private readonly defaultVolume: number;
  private readonly timeoutMs: number;

  constructor(options: AudioActionOptions = {}) {
    this.assetsDir = path.resolve(options.assetsDir ?? "public/assets");
    this.player = options.player ?? new OsAudioPlayer();
    this.defaultVolume = Math.max(0, Math.min(1, options.defaultVolume ?? 0.8));
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async handle(job: ActionJob): Promise<AudioActionResult> {
    if (job.actionType !== "sound_play") {
      return { played: false, reason: "ignored_action_type" };
    }

    const rawFile = job.payload.file;
    if (typeof rawFile !== "string") {
      return { played: false, reason: "missing_file" };
    }

    const resolved = resolveSafeAssetPath(this.assetsDir, rawFile);
    if (!resolved.ok) {
      console.warn(`[audio] Blocked audio file "${rawFile}": ${resolved.reason}`);
      return { played: false, reason: resolved.reason };
    }

    if (!fs.existsSync(resolved.filePath)) {
      console.warn(`[audio] Audio file not found: ${resolved.filePath}`);
      return { played: false, filePath: resolved.filePath, reason: "file_not_found" };
    }

    const rawVolume = Number(job.payload.volume ?? this.defaultVolume);
    const volume = Number.isFinite(rawVolume)
      ? Math.max(0, Math.min(1, rawVolume))
      : this.defaultVolume;

    try {
      await this.player.play(resolved.filePath, { volume, timeoutMs: this.timeoutMs });
      return { played: true, filePath: resolved.filePath };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[audio] Failed to play "${resolved.filePath}": ${message}`);
      return { played: false, filePath: resolved.filePath, reason: "player_error" };
    }
  }
}
