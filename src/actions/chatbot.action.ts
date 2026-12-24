import type { ActionJob } from "../engine/rule-engine.js";

export interface ChatReplySender {
  sendReply(message: string, context: { eventId: string; userId?: string }): Promise<void>;
}

export interface ChatbotActionOptions {
  enabled?: boolean;
  allowedCommands?: string[];
  blacklist?: string[];
  maxLength?: number;
  rateLimitMs?: number;
  perUserRateLimitMs?: number;
  sender?: ChatReplySender;
  now?: () => number;
}

export interface ChatbotActionResult {
  executed: boolean;
  message?: string;
  reason?: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

class NoopChatReplySender implements ChatReplySender {
  async sendReply(): Promise<void> {
    throw new Error("ChatReplySender is not configured");
  }
}

export class ChatbotActionHandler {
  private readonly enabled: boolean;
  private readonly allowedCommands: Set<string>;
  private readonly blacklist: string[];
  private readonly maxLength: number;
  private readonly rateLimitMs: number;
  private readonly perUserRateLimitMs: number;
  private readonly sender: ChatReplySender;
  private readonly now: () => number;

  private lastGlobalReplyAt = 0;
  private readonly lastUserReplyAt = new Map<string, number>();

  constructor(options: ChatbotActionOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.allowedCommands = new Set(
      (options.allowedCommands ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean),
    );
    this.blacklist = options.blacklist ?? [];
    this.maxLength = Math.max(1, options.maxLength ?? 200);
    this.rateLimitMs = Math.max(0, options.rateLimitMs ?? 2000);
    this.perUserRateLimitMs = Math.max(0, options.perUserRateLimitMs ?? 5000);
    this.sender = options.sender ?? new NoopChatReplySender();
    this.now = options.now ?? (() => Date.now());
  }

  async handle(job: ActionJob): Promise<ChatbotActionResult> {
    if (job.actionType !== "chat_reply") {
      return { executed: false, reason: "ignored_action_type" };
    }
    if (!this.enabled) {
      return { executed: false, reason: "feature_disabled" };
    }

    const command =
      typeof job.payload.command === "string" ? job.payload.command.trim().toLowerCase() : "";
    if (this.allowedCommands.size > 0 && (!command || !this.allowedCommands.has(command))) {
      return { executed: false, reason: "command_not_allowlisted" };
    }
    if (this.allowedCommands.size === 0) {
      return { executed: false, reason: "command_not_allowlisted" };
    }

    const rawMessage = typeof job.payload.message === "string" ? job.payload.message.trim() : "";
    if (!rawMessage) {
      return { executed: false, reason: "empty_message" };
    }

    for (const rawWord of this.blacklist) {
      const word = rawWord.trim();
      if (!word) continue;
      if (new RegExp(`\\b${escapeRegex(word)}\\b`, "i").test(rawMessage)) {
        return { executed: false, reason: `blacklisted_word:${word}` };
      }
    }

    const nowMs = this.now();
    if (this.rateLimitMs > 0 && nowMs - this.lastGlobalReplyAt < this.rateLimitMs) {
      return { executed: false, reason: "rate_limited_global" };
    }

    if (job.userId && this.perUserRateLimitMs > 0) {
      const lastUser = this.lastUserReplyAt.get(job.userId) ?? 0;
      if (nowMs - lastUser < this.perUserRateLimitMs) {
        return { executed: false, reason: "rate_limited_user" };
      }
    }

    const message = rawMessage.slice(0, this.maxLength);
    try {
      await this.sender.sendReply(message, { eventId: job.eventId, userId: job.userId });
      this.lastGlobalReplyAt = nowMs;
      if (job.userId) {
        this.lastUserReplyAt.set(job.userId, nowMs);
      }
      return { executed: true, message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[chatbot] Failed to send reply: ${msg}`);
      return { executed: false, message, reason: "sender_error" };
    }
  }
}
