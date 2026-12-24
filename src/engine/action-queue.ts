import type { ActionJob, ActionPriority } from "./rule-engine.js";

export type ActionHandler = (job: ActionJob) => Promise<void> | void;

export type OverflowPolicy = "drop_newest" | "drop_oldest_low";

export interface QueueStats {
  pending: number;
  inFlight: boolean;
  completed: number;
  failed: number;
  dropped: number;
  paused: boolean;
  byPriority: Record<ActionPriority, number>;
}

export interface ActionQueueOptions {
  handler: ActionHandler;
  maxSize?: number;
  overflowPolicy?: OverflowPolicy;
  jobTimeoutMs?: number;
  onError?: (error: unknown, job: ActionJob) => void;
  onDrop?: (job: ActionJob, reason: "overflow") => void;
}

const PRIORITY_ORDER: readonly ActionPriority[] = [
  "critical",
  "high",
  "normal",
  "low",
] as const;

const DROP_ORDER_LOW_TO_HIGH: readonly ActionPriority[] = [
  "low",
  "normal",
  "high",
  "critical",
] as const;

export class ActionQueue {
  private readonly handler: ActionHandler;
  private readonly maxSize: number;
  private readonly overflowPolicy: OverflowPolicy;
  private readonly jobTimeoutMs: number;
  private readonly onError?: (error: unknown, job: ActionJob) => void;
  private readonly onDrop?: (job: ActionJob, reason: "overflow") => void;

  private readonly buckets: Record<ActionPriority, ActionJob[]> = {
    critical: [],
    high: [],
    normal: [],
    low: [],
  };

  private paused = false;
  private inFlight = false;
  private completed = 0;
  private failed = 0;
  private dropped = 0;
  private drainWaiters: Array<() => void> = [];

  constructor(options: ActionQueueOptions) {
    this.handler = options.handler;
    this.maxSize = Math.max(1, options.maxSize ?? 500);
    this.overflowPolicy = options.overflowPolicy ?? "drop_newest";
    this.jobTimeoutMs = Math.max(0, options.jobTimeoutMs ?? 0);
    this.onError = options.onError;
    this.onDrop = options.onDrop;
  }

  enqueue(job: ActionJob): boolean {
    if (this.getPendingCount() >= this.maxSize) {
      if (this.overflowPolicy === "drop_oldest_low") {
        const evicted = this.evictOldestLowestPriority();
        if (evicted) {
          this.dropped += 1;
          this.onDrop?.(evicted, "overflow");
        } else {
          this.dropped += 1;
          this.onDrop?.(job, "overflow");
          return false;
        }
      } else {
        this.dropped += 1;
        this.onDrop?.(job, "overflow");
        return false;
      }
    }

    this.buckets[job.priority].push(job);
    this.scheduleNext();
    return true;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.scheduleNext();
  }

  clear(): number {
    let cleared = 0;
    for (const priority of PRIORITY_ORDER) {
      cleared += this.buckets[priority].length;
      this.buckets[priority].length = 0;
    }
    if (!this.inFlight) {
      this.resolveDrainWaiters();
    }
    return cleared;
  }

  drain(): Promise<void> {
    if (!this.inFlight && this.getPendingCount() === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }

  getStats(): QueueStats {
    return {
      pending: this.getPendingCount(),
      inFlight: this.inFlight,
      completed: this.completed,
      failed: this.failed,
      dropped: this.dropped,
      paused: this.paused,
      byPriority: {
        critical: this.buckets.critical.length,
        high: this.buckets.high.length,
        normal: this.buckets.normal.length,
        low: this.buckets.low.length,
      },
    };
  }

  private getPendingCount(): number {
    return (
      this.buckets.critical.length +
      this.buckets.high.length +
      this.buckets.normal.length +
      this.buckets.low.length
    );
  }

  private dequeueNext(): ActionJob | undefined {
    for (const priority of PRIORITY_ORDER) {
      const bucket = this.buckets[priority];
      if (bucket.length > 0) {
        return bucket.shift();
      }
    }
    return undefined;
  }

  private evictOldestLowestPriority(): ActionJob | undefined {
    for (const priority of DROP_ORDER_LOW_TO_HIGH) {
      const bucket = this.buckets[priority];
      if (bucket.length > 0) {
        return bucket.shift();
      }
    }
    return undefined;
  }

  private scheduleNext(): void {
    if (this.paused || this.inFlight) return;
    const nextJob = this.dequeueNext();
    if (!nextJob) {
      this.resolveDrainWaiters();
      return;
    }

    this.inFlight = true;
    void this.runJob(nextJob);
  }

  private async runJob(job: ActionJob): Promise<void> {
    try {
      await this.executeWithOptionalTimeout(job);
      this.completed += 1;
    } catch (err) {
      this.failed += 1;
      this.onError?.(err, job);
    } finally {
      this.inFlight = false;
      if (!this.paused && this.getPendingCount() > 0) {
        this.scheduleNext();
      } else if (this.getPendingCount() === 0) {
        this.resolveDrainWaiters();
      }
    }
  }

  private executeWithOptionalTimeout(job: ActionJob): Promise<void> {
    if (this.jobTimeoutMs <= 0) {
      return Promise.resolve().then(() => this.handler(job));
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`ActionJob "${job.jobId}" timed out after ${this.jobTimeoutMs}ms`));
      }, this.jobTimeoutMs);

      Promise.resolve()
        .then(() => this.handler(job))
        .then(
          () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
          },
          (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
          },
        );
    });
  }

  private resolveDrainWaiters(): void {
    if (this.drainWaiters.length === 0) return;
    const waiters = this.drainWaiters;
    this.drainWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }
}
