import { execFile } from "node:child_process";
import type { ActionJob } from "../engine/rule-engine.js";

export type BlacklistMode = "drop" | "redact";

export interface TtsSynthesizeOptions {
  voice?: string;
  rate?: number;
  volume?: number;
  timeoutMs?: number;
}

export interface TtsSynthesizer {
  speak(text: string, options: TtsSynthesizeOptions): Promise<void>;
}

export interface TtsActionResult {
  spoken: boolean;
  text?: string;
  reason?: string;
}

export interface TtsActionOptions {
  synthesizer?: TtsSynthesizer;
  blacklist?: string[];
  blacklistMode?: BlacklistMode;
  allowedRoles?: string[];
  maxLength?: number;
  timeoutMs?: number;
}

export interface TtsTemplateContext {
  user?: string;
  gift?: string;
  message?: string;
}

export function renderTtsTemplate(
  template: string,
  context: TtsTemplateContext,
): string {
  return template
    .replaceAll("{user}", context.user ?? "")
    .replaceAll("{gift}", context.gift ?? "")
    .replaceAll("{message}", context.message ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function scrubBlacklistedWords(
  text: string,
  blacklist: readonly string[],
  mode: BlacklistMode = "drop",
): { allowed: boolean; text: string; matched?: string } {
  let output = text;
  for (const rawWord of blacklist) {
    const word = rawWord.trim();
    if (!word) continue;
    const regex = new RegExp(`\\b${escapeRegex(word)}\\b`, "gi");
    if (regex.test(output)) {
      if (mode === "drop") {
        return { allowed: false, text: "", matched: word };
      }
      output = output.replace(regex, "***");
    }
  }
  return { allowed: true, text: output };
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

export class OsTtsSynthesizer implements TtsSynthesizer {
  async speak(text: string, options: TtsSynthesizeOptions): Promise<void> {
    const timeoutMs = options.timeoutMs ?? 20_000;
    const volume = Math.max(
      0,
      Math.min(100, Math.round((options.volume ?? 0.9) * 100)),
    );
    const rate = Math.max(-10, Math.min(10, Math.round(options.rate ?? 0)));

    if (process.platform === "win32") {
      // Zero shell interpolation: text/voice passed strictly via environment variables
      await runFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Volume = [int]$env:WEARETIK_TTS_VOLUME; $s.Rate = [int]$env:WEARETIK_TTS_RATE; if ($env:WEARETIK_TTS_VOICE) { try { $s.SelectVoice($env:WEARETIK_TTS_VOICE) } catch {} }; $s.Speak($env:WEARETIK_TTS_TEXT)",
        ],
        timeoutMs,
        {
          ...process.env,
          WEARETIK_TTS_TEXT: text,
          WEARETIK_TTS_VOICE: options.voice ?? "",
          WEARETIK_TTS_VOLUME: String(volume),
          WEARETIK_TTS_RATE: String(rate),
        },
      );
      return;
    }

    if (process.platform === "darwin") {
      const args: string[] = [];
      if (options.voice) {
        args.push("-v", options.voice);
      }
      args.push("--", text);
      await runFile("say", args, timeoutMs);
      return;
    }

    const candidates: Array<{ cmd: string; args: string[] }> = [
      { cmd: "espeak-ng", args: ["-a", String(Math.round(volume * 2)), "--", text] },
      { cmd: "espeak", args: ["-a", String(Math.round(volume * 2)), "--", text] },
      { cmd: "spd-say", args: ["--", text] },
    ];
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        await runFile(candidate.cmd, candidate.args, timeoutMs);
        return;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError ?? new Error("No local TTS binary available");
  }
}

export class TtsActionHandler {
  private readonly synthesizer: TtsSynthesizer;
  private readonly blacklist: string[];
  private readonly blacklistMode: BlacklistMode;
  private readonly allowedRoles: Set<string> | null;
  private readonly maxLength: number;
  private readonly timeoutMs: number;

  constructor(options: TtsActionOptions = {}) {
    this.synthesizer = options.synthesizer ?? new OsTtsSynthesizer();
    this.blacklist = options.blacklist ?? [];
    this.blacklistMode = options.blacklistMode ?? "drop";
    this.allowedRoles = options.allowedRoles
      ? new Set(options.allowedRoles.map((r) => r.toLowerCase()))
      : null;
    this.maxLength = Math.max(1, options.maxLength ?? 200);
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  async handle(job: ActionJob): Promise<TtsActionResult> {
    if (job.actionType !== "tts_speak") {
      return { spoken: false, reason: "ignored_action_type" };
    }

    const userObj =
      typeof job.payload.user === "object" && job.payload.user !== null
        ? (job.payload.user as Record<string, unknown>)
        : {};
    const eventPayload =
      typeof job.payload.eventPayload === "object" &&
      job.payload.eventPayload !== null
        ? (job.payload.eventPayload as Record<string, unknown>)
        : {};

    const roleRaw =
      typeof job.payload.role === "string"
        ? job.payload.role
        : typeof userObj.role === "string"
          ? userObj.role
          : "viewer";
    const role = roleRaw.trim().toLowerCase() || "viewer";

    const jobAllowedRoles = Array.isArray(job.payload.allowedRoles)
      ? new Set(
          job.payload.allowedRoles
            .filter((r): r is string => typeof r === "string")
            .map((r) => r.toLowerCase()),
        )
      : this.allowedRoles;

    if (jobAllowedRoles && !jobAllowedRoles.has(role)) {
      return { spoken: false, reason: `role_not_allowed:${role}` };
    }

    const template =
      typeof job.payload.template === "string"
        ? job.payload.template
        : typeof job.payload.message === "string"
          ? job.payload.message
          : "{message}";

    const context: TtsTemplateContext = {
      user:
        typeof userObj.nickname === "string"
          ? userObj.nickname
          : typeof userObj.uniqueId === "string"
            ? userObj.uniqueId
            : "",
      gift:
        typeof eventPayload.giftName === "string" ? eventPayload.giftName : "",
      message:
        typeof job.payload.message === "string"
          ? job.payload.message
          : typeof eventPayload.comment === "string"
            ? eventPayload.comment
            : "",
    };

    const rendered = renderTtsTemplate(template, context);
    if (!rendered) {
      return { spoken: false, reason: "empty_text" };
    }

    const scrubbed = scrubBlacklistedWords(
      rendered,
      this.blacklist,
      this.blacklistMode,
    );
    if (!scrubbed.allowed) {
      return {
        spoken: false,
        reason: `blacklisted_word:${scrubbed.matched ?? ""}`,
      };
    }

    const finalText = scrubbed.text.slice(0, this.maxLength).trim();
    if (!finalText) {
      return { spoken: false, reason: "empty_after_filter" };
    }

    try {
      await this.synthesizer.speak(finalText, {
        voice: typeof job.payload.voice === "string" ? job.payload.voice : undefined,
        rate: typeof job.payload.rate === "number" ? job.payload.rate : undefined,
        volume: typeof job.payload.volume === "number" ? job.payload.volume : undefined,
        timeoutMs: this.timeoutMs,
      });
      return { spoken: true, text: finalText };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[tts] Failed to synthesize speech: ${message}`);
      return { spoken: false, text: finalText, reason: "synthesizer_error" };
    }
  }
}
