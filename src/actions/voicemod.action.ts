import type { ActionJob } from "../engine/rule-engine.js";

export type FetchLike = typeof globalThis.fetch;

export interface VoicemodActionOptions {
  enabled?: boolean;
  bridgeUrl?: string;
  defaultVoiceId?: string;
  timeoutMs?: number;
  fetchFn?: FetchLike;
}

export interface VoicemodActionResult {
  executed: boolean;
  voiceId?: string;
  revertScheduled?: boolean;
  statusCode?: number;
  reason?: string;
}

const VALID_VOICE_ID = /^[a-zA-Z0-9._-]{1,64}$/;

export class VoicemodActionHandler {
  private readonly enabled: boolean;
  private readonly bridgeUrl: string;
  private readonly defaultVoiceId: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchLike;
  private revertTimer: NodeJS.Timeout | null = null;
  private activeVoiceId: string | null = null;

  constructor(options: VoicemodActionOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.bridgeUrl = (options.bridgeUrl ?? "http://127.0.0.1:59129").replace(/\/+$/, "");
    this.defaultVoiceId = (options.defaultVoiceId ?? "clean").trim();
    this.timeoutMs = Math.max(100, options.timeoutMs ?? 2000);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  getActiveVoiceId(): string | null {
    return this.activeVoiceId;
  }

  hasPendingRevert(): boolean {
    return this.revertTimer !== null;
  }

  dispose(): void {
    if (this.revertTimer) {
      clearTimeout(this.revertTimer);
      this.revertTimer = null;
    }
  }

  private async sendVoiceChange(
    voiceId: string,
    job?: ActionJob,
  ): Promise<{ ok: boolean; statusCode?: number; reason?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(`${this.bridgeUrl}/v1/voices/select`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(job ? { "x-wearetik-job-id": job.jobId, "x-wearetik-rule-id": job.ruleId } : {}),
        },
        body: JSON.stringify({ voiceId }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        return { ok: false, statusCode: res.status, reason: `http_${res.status}` };
      }
      this.activeVoiceId = voiceId;
      return { ok: true, statusCode: res.status };
    } catch (err) {
      clearTimeout(timer);
      const reason =
        err instanceof Error && err.name === "AbortError"
          ? "timeout"
          : "voicemod_offline";
      return { ok: false, reason };
    }
  }

  async handle(job: ActionJob): Promise<VoicemodActionResult> {
    if (job.actionType !== "voicemod_action") {
      return { executed: false, reason: "ignored_action_type" };
    }
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const rawVoiceId =
      typeof job.payload.voiceId === "string"
        ? job.payload.voiceId
        : typeof job.payload.voice_id === "string"
          ? job.payload.voice_id
          : "";
    const voiceId = rawVoiceId.trim();
    if (!VALID_VOICE_ID.test(voiceId)) {
      return { executed: false, reason: "invalid_voice_id" };
    }

    const result = await this.sendVoiceChange(voiceId, job);
    if (!result.ok) {
      return {
        executed: false,
        voiceId,
        statusCode: result.statusCode,
        reason: result.reason,
      };
    }

    // Always cancel any prior revert timer when a newer voice switch succeeds
    this.dispose();

    const rawDuration = job.payload.durationMs ?? job.payload.duration_ms;
    const durationMs =
      typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.min(300_000, Math.round(rawDuration))
        : 0;

    let revertScheduled = false;
    if (durationMs > 0 && VALID_VOICE_ID.test(this.defaultVoiceId) && this.defaultVoiceId !== voiceId) {
      revertScheduled = true;
      this.revertTimer = setTimeout(() => {
        this.revertTimer = null;
        void this.sendVoiceChange(this.defaultVoiceId);
      }, durationMs);
      this.revertTimer.unref?.();
    }

    return {
      executed: true,
      voiceId,
      revertScheduled,
      statusCode: result.statusCode,
    };
  }
}

export async function executeVoicemodAction(
  job: ActionJob,
  deps: VoicemodActionOptions = {},
): Promise<VoicemodActionResult> {
  return new VoicemodActionHandler(deps).handle(job);
}
