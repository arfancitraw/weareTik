import crypto from "node:crypto";
import {
  isLiveEventType,
  type LiveEvent,
  type LiveEventType,
} from "../connectors/event-source.js";

export type ActionPriority = "critical" | "high" | "normal" | "low";

export interface RuleTrigger {
  type: LiveEventType;
  /** Gift-only: true waits for repeatEnd === true (default for gifts). Set false to trigger mid-streak. */
  onStreakEnd?: boolean;
  giftId?: string;
  giftName?: string;
  minDiamonds?: number;
  minLikes?: number;
  commentIncludes?: string;
  commentStartsWith?: string;
  commentRegex?: string;
}

export interface RuleCooldownConfig {
  globalMs?: number;
  perUserMs?: number;
}

export interface RuleActionTemplate {
  actionType: string;
  priority?: ActionPriority;
  params?: Record<string, unknown>;
}

export interface RuleDefinition {
  id: string;
  name: string;
  enabled: boolean;
  trigger: RuleTrigger;
  cooldown?: RuleCooldownConfig;
  actions: RuleActionTemplate[];
}

export interface ActionJob {
  jobId: string;
  ruleId: string;
  eventId: string;
  sessionId: string;
  actionType: string;
  priority: ActionPriority;
  enqueuedAt: number;
  userId?: string;
  payload: Record<string, unknown>;
}

export interface ProgressUpdate {
  eventId: string;
  type: "gift_streak_progress" | "like_progress";
  userId?: string;
  data: Record<string, unknown>;
}

export interface CooldownSuppression {
  ruleId: string;
  key: string;
  expiresAt: number;
}

export interface RuleEvaluationResult {
  eventId: string;
  duplicate: boolean;
  skippedReason?: "invalid_event" | "duplicate_event_id";
  jobs: ActionJob[];
  progressUpdates: ProgressUpdate[];
  suppressedByCooldown: CooldownSuppression[];
}

export interface CooldownStore {
  getCooldown(key: string): number | null;
  setCooldown(key: string, expiresAtMs: number): void;
}

export class InMemoryCooldownStore implements CooldownStore {
  private readonly store = new Map<string, number>();

  getCooldown(key: string): number | null {
    return this.store.get(key) ?? null;
  }

  setCooldown(key: string, expiresAtMs: number): void {
    this.store.set(key, expiresAtMs);
  }
}

export interface RuleEngineOptions {
  rules?: RuleDefinition[];
  cooldownStore?: CooldownStore;
  now?: () => number;
  maxSeenEventIds?: number;
}

function toFiniteNonNegative(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function compileSafeRegex(pattern: string, ruleId: string): RegExp | null {
  try {
    return new RegExp(pattern, "i");
  } catch {
    console.warn(`[rule-engine] Invalid commentRegex in rule "${ruleId}", skipping regex match.`);
    return null;
  }
}

export class RuleEngine {
  private rules: RuleDefinition[] = [];
  private readonly regexCache = new Map<string, RegExp | null>();
  private readonly cooldownStore: CooldownStore;
  private readonly now: () => number;
  private readonly maxSeenEventIds: number;
  private readonly seenEventIds = new Set<string>();
  private readonly seenOrder: string[] = [];

  constructor(options: RuleEngineOptions = {}) {
    this.cooldownStore = options.cooldownStore ?? new InMemoryCooldownStore();
    this.now = options.now ?? (() => Date.now());
    this.maxSeenEventIds = Math.max(1, options.maxSeenEventIds ?? 10_000);
    if (options.rules) {
      this.setRules(options.rules);
    }
  }

  setRules(rules: RuleDefinition[]): void {
    this.rules = [...rules];
    this.regexCache.clear();
    for (const rule of this.rules) {
      if (rule.trigger.commentRegex) {
        this.regexCache.set(
          rule.id,
          compileSafeRegex(rule.trigger.commentRegex, rule.id),
        );
      }
    }
  }

  resetDedupe(): void {
    this.seenEventIds.clear();
    this.seenOrder.length = 0;
  }

  evaluate(event: LiveEvent): RuleEvaluationResult {
    const emptyResult: RuleEvaluationResult = {
      eventId: typeof event?.eventId === "string" ? event.eventId : "",
      duplicate: false,
      jobs: [],
      progressUpdates: [],
      suppressedByCooldown: [],
    };

    if (!this.isValidEvent(event)) {
      return { ...emptyResult, skippedReason: "invalid_event" };
    }

    if (this.seenEventIds.has(event.eventId)) {
      return {
        ...emptyResult,
        duplicate: true,
        skippedReason: "duplicate_event_id",
      };
    }
    this.recordSeenEventId(event.eventId);

    const nowMs = this.now();
    const userId = event.user?.userId?.trim() || undefined;
    const progressUpdates: ProgressUpdate[] = [];
    const jobs: ActionJob[] = [];
    const suppressedByCooldown: CooldownSuppression[] = [];

    const isGift = event.type === "gift";
    const repeatEnd = isGift ? event.payload.repeatEnd !== false : true;

    if (isGift && !repeatEnd) {
      const diamondCount = toFiniteNonNegative(event.payload.diamondCount, 0);
      const repeatCount = Math.max(1, Math.floor(toFiniteNonNegative(event.payload.repeatCount, 1)));
      progressUpdates.push({
        eventId: event.eventId,
        type: "gift_streak_progress",
        userId,
        data: {
          giftId: event.payload.giftId,
          giftName: event.payload.giftName,
          diamondCount,
          repeatCount,
          totalDiamonds: diamondCount * repeatCount,
        },
      });
    } else if (event.type === "like") {
      const likeCount = toFiniteNonNegative(event.payload.likeCount, 1);
      progressUpdates.push({
        eventId: event.eventId,
        type: "like_progress",
        userId,
        data: { likeCount },
      });
    }

    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      if (!this.matchesTrigger(rule, event, repeatEnd)) continue;
      if (rule.actions.length === 0) continue;

      const suppression = this.checkCooldown(rule, userId, nowMs);
      if (suppression) {
        suppressedByCooldown.push(suppression);
        continue;
      }

      for (const action of rule.actions) {
        jobs.push({
          jobId: `job-${crypto.randomUUID()}`,
          ruleId: rule.id,
          eventId: event.eventId,
          sessionId: event.sessionId,
          actionType: action.actionType,
          priority: action.priority ?? "normal",
          enqueuedAt: nowMs,
          userId,
          payload: {
            ...(action.params ?? {}),
            eventType: event.type,
            eventPayload: event.payload,
            user: event.user,
          },
        });
      }

      this.applyCooldown(rule, userId, nowMs);
    }

    return {
      eventId: event.eventId,
      duplicate: false,
      jobs,
      progressUpdates,
      suppressedByCooldown,
    };
  }

  private isValidEvent(event: unknown): event is LiveEvent {
    if (typeof event !== "object" || event === null || Array.isArray(event)) {
      return false;
    }
    const candidate = event as Partial<LiveEvent>;
    if (typeof candidate.eventId !== "string" || candidate.eventId.trim().length === 0) {
      return false;
    }
    if (typeof candidate.sessionId !== "string" || candidate.sessionId.trim().length === 0) {
      return false;
    }
    if (!isLiveEventType(candidate.type)) {
      return false;
    }
    if (
      typeof candidate.payload !== "object" ||
      candidate.payload === null ||
      Array.isArray(candidate.payload)
    ) {
      return false;
    }
    return true;
  }

  private recordSeenEventId(eventId: string): void {
    this.seenEventIds.add(eventId);
    this.seenOrder.push(eventId);
    while (this.seenOrder.length > this.maxSeenEventIds) {
      const oldest = this.seenOrder.shift();
      if (oldest !== undefined) {
        this.seenEventIds.delete(oldest);
      }
    }
  }

  private matchesTrigger(
    rule: RuleDefinition,
    event: LiveEvent,
    repeatEnd: boolean,
  ): boolean {
    const t = rule.trigger;
    if (t.type !== event.type) return false;

    if (event.type === "gift") {
      // DEC-005: default gift rules wait for streak completion (repeatEnd === true)
      const requireStreakEnd = t.onStreakEnd !== false;
      if (requireStreakEnd && !repeatEnd) {
        return false;
      }

      if (t.giftId !== undefined && String(event.payload.giftId ?? "") !== t.giftId) {
        return false;
      }
      if (t.giftName !== undefined) {
        const eventGiftName = String(event.payload.giftName ?? "").toLowerCase();
        if (eventGiftName !== t.giftName.toLowerCase()) {
          return false;
        }
      }
      if (t.minDiamonds !== undefined) {
        const diamondCount = toFiniteNonNegative(event.payload.diamondCount, 0);
        const repeatCount = Math.max(
          1,
          Math.floor(toFiniteNonNegative(event.payload.repeatCount, 1)),
        );
        const totalDiamonds = diamondCount * repeatCount;
        if (totalDiamonds < t.minDiamonds) {
          return false;
        }
      }
    }

    if (event.type === "like" && t.minLikes !== undefined) {
      const likeCount = toFiniteNonNegative(event.payload.likeCount, 0);
      if (likeCount < t.minLikes) {
        return false;
      }
    }

    if (event.type === "chat") {
      const comment = typeof event.payload.comment === "string" ? event.payload.comment : "";
      const lower = comment.toLowerCase();
      if (t.commentIncludes !== undefined && !lower.includes(t.commentIncludes.toLowerCase())) {
        return false;
      }
      if (t.commentStartsWith !== undefined && !lower.startsWith(t.commentStartsWith.toLowerCase())) {
        return false;
      }
      if (t.commentRegex !== undefined) {
        const compiled = this.regexCache.get(rule.id);
        if (!compiled || !compiled.test(comment)) {
          return false;
        }
      }
    }

    return true;
  }

  private checkCooldown(
    rule: RuleDefinition,
    userId: string | undefined,
    nowMs: number,
  ): CooldownSuppression | null {
    const cd = rule.cooldown;
    if (!cd) return null;

    if (cd.globalMs && cd.globalMs > 0) {
      const globalKey = `rule:${rule.id}`;
      const expiresAt = this.cooldownStore.getCooldown(globalKey);
      if (expiresAt !== null && expiresAt > nowMs) {
        return { ruleId: rule.id, key: globalKey, expiresAt };
      }
    }

    if (cd.perUserMs && cd.perUserMs > 0 && userId) {
      const userKey = `rule:${rule.id}:user:${userId}`;
      const expiresAt = this.cooldownStore.getCooldown(userKey);
      if (expiresAt !== null && expiresAt > nowMs) {
        return { ruleId: rule.id, key: userKey, expiresAt };
      }
    }

    return null;
  }

  private applyCooldown(
    rule: RuleDefinition,
    userId: string | undefined,
    nowMs: number,
  ): void {
    const cd = rule.cooldown;
    if (!cd) return;

    if (cd.globalMs && cd.globalMs > 0) {
      this.cooldownStore.setCooldown(`rule:${rule.id}`, nowMs + cd.globalMs);
    }

    if (cd.perUserMs && cd.perUserMs > 0 && userId) {
      this.cooldownStore.setCooldown(
        `rule:${rule.id}:user:${userId}`,
        nowMs + cd.perUserMs,
      );
    }
  }
}
