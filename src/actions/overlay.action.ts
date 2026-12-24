import type { ActionJob } from "../engine/rule-engine.js";

export interface OverlayBroadcaster {
  broadcastAlert(data: Record<string, unknown>): void;
  broadcastGoalUpdate(goalId: string, data: Record<string, unknown>): void;
  broadcastCounterUpdate(counterId: string, data: Record<string, unknown>): void;
  broadcastWidgetState(widgetId: string, data: Record<string, unknown>): void;
}

export interface OverlayActionResult {
  dispatched: boolean;
  channel?:
    | "overlay:alert"
    | "overlay:goal_update"
    | "overlay:counter_update"
    | "overlay:widget_state";
  id?: string;
}

export class OverlayActionHandler {
  constructor(private readonly broadcaster: OverlayBroadcaster) {}

  handle(job: ActionJob): OverlayActionResult {
    const payload = job.payload;

    switch (job.actionType) {
      case "alert_show": {
        this.broadcaster.broadcastAlert({
          ...payload,
          jobId: job.jobId,
          ruleId: job.ruleId,
          eventId: job.eventId,
        });
        return { dispatched: true, channel: "overlay:alert" };
      }

      case "goal_update": {
        const goalId =
          typeof payload.goalId === "string" && payload.goalId.trim().length > 0
            ? payload.goalId.trim()
            : "default";
        this.broadcaster.broadcastGoalUpdate(goalId, {
          ...payload,
          goalId,
          eventId: job.eventId,
        });
        return { dispatched: true, channel: "overlay:goal_update", id: goalId };
      }

      case "counter_update": {
        const counterId =
          typeof payload.counterId === "string" && payload.counterId.trim().length > 0
            ? payload.counterId.trim()
            : "default";
        this.broadcaster.broadcastCounterUpdate(counterId, {
          ...payload,
          counterId,
          eventId: job.eventId,
        });
        return {
          dispatched: true,
          channel: "overlay:counter_update",
          id: counterId,
        };
      }

      case "widget_state": {
        const widgetId =
          typeof payload.widgetId === "string" && payload.widgetId.trim().length > 0
            ? payload.widgetId.trim()
            : "default";
        this.broadcaster.broadcastWidgetState(widgetId, {
          ...payload,
          widgetId,
          eventId: job.eventId,
        });
        return {
          dispatched: true,
          channel: "overlay:widget_state",
          id: widgetId,
        };
      }

      default:
        return { dispatched: false };
    }
  }
}
