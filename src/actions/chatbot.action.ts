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
  perRuleRateLimitMs?: number;
  perUserRateLimitMs?: number;
  sender?: ChatReplySender;
  now?: () => number;
}

export interface ChatbotActionResult {
  executed: boolean;
  message?: string;
  reason?: string;
}

export interface ChatbotTemplateContext {
  user?: string;
  points?: number;
  level?: number;
  message?: string;
  command?: string;
}

export function renderChatbotTemplate(
  template: string,
  context: ChatbotTemplateContext,
): string {
  return template
    .replaceAll("{user}", context.user ?? "")
    .replaceAll("{points}", context.points !== undefined ? String(context.points) : "0")
    .replaceAll("{level}", context.level !== undefined ? String(context.level) : "1")
    .replaceAll("{message}", context.message ?? "")
    .replaceAll("{command}", context.command ?? "")
    .replace(/\s+/g, " ")
    .trim();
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
  private readonly perRuleRateLimitMs: number;
  private readonly perUserRateLimitMs: number;
  private readonly sender: ChatReplySender;
  private readonly now: () => number;

  private lastGlobalReplyAt: number | undefined;
  private readonly lastRuleReplyAt = new Map<string, number>();
  private readonly lastUserReplyAt = new Map<string, number>();

  constructor(options: ChatbotActionOptions = {}) {
    this.enabled = options.enabled ?? false;
    this.allowedCommands = new Set(
      (options.allowedCommands ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean),
    );
    this.blacklist = options.blacklist ?? [];
    this.maxLength = Math.max(1, options.maxLength ?? 200);
    this.rateLimitMs = Math.max(0, options.rateLimitMs ?? 2000);
    this.perRuleRateLimitMs = Math.max(0, options.perRuleRateLimitMs ?? 0);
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
    if (this.allowedCommands.size === 0 || !command || !this.allowedCommands.has(command)) {
      return { executed: false, reason: "command_not_allowlisted" };
    }

    const userObj =
      typeof job.payload.user === "object" && job.payload.user !== null
        ? (job.payload.user as Record<string, unknown>)
        : {};
    const template =
      typeof job.payload.template === "string"
        ? job.payload.template
        : typeof job.payload.message === "string"
          ? job.payload.message
          : "";

    const rawMessage = renderChatbotTemplate(template, {
      user:
        typeof userObj.nickname === "string"
          ? userObj.nickname
          : typeof userObj.uniqueId === "string"
            ? userObj.uniqueId
            : "",
      points: typeof job.payload.points === "number" ? job.payload.points : undefined,
      level: typeof job.payload.level === "number" ? job.payload.level : undefined,
      message: typeof job.payload.message === "string" ? job.payload.message : "",
      command,
    });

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
    if (
      this.rateLimitMs > 0 &&
      this.lastGlobalReplyAt !== undefined &&
      nowMs - this.lastGlobalReplyAt < this.rateLimitMs
    ) {
      return { executed: false, reason: "rate_limited_global" };
    }

    if (this.perRuleRateLimitMs > 0) {
      const lastRule = this.lastRuleReplyAt.get(job.ruleId);
      if (lastRule !== undefined && nowMs - lastRule < this.perRuleRateLimitMs) {
        return { executed: false, reason: "rate_limited_rule" };
      }
    }

    if (job.userId && this.perUserRateLimitMs > 0) {
      const lastUser = this.lastUserReplyAt.get(job.userId);
      if (lastUser !== undefined && nowMs - lastUser < this.perUserRateLimitMs) {
        return { executed: false, reason: "rate_limited_user" };
      }
    }

    const message = rawMessage.slice(0, this.maxLength);
    try {
      await this.sender.sendReply(message, { eventId: job.eventId, userId: job.userId });
      this.lastGlobalReplyAt = nowMs;
      this.lastRuleReplyAt.set(job.ruleId, nowMs);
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

export async function executeChatbotAction(
  job: ActionJob,
  deps: ChatbotActionOptions = {},
): Promise<ChatbotActionResult> {
  return new ChatbotActionHandler(deps).handle(job);
}
