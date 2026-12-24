import type { LiveEvent, RoomStatusPayload } from "../connectors/event-source.js";

type Listener<T> = (payload: T) => void;

export class EventBus {
  private readonly eventListeners = new Set<Listener<LiveEvent>>();
  private readonly statusListeners = new Set<Listener<RoomStatusPayload>>();

  onEvent(listener: Listener<LiveEvent>): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onStatus(listener: Listener<RoomStatusPayload>): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  emitEvent(event: LiveEvent): void {
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch (err) {
        console.error("[event-bus] event listener error:", err);
      }
    }
  }

  emitStatus(status: RoomStatusPayload): void {
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch (err) {
        console.error("[event-bus] status listener error:", err);
      }
    }
  }

  clear(): void {
    this.eventListeners.clear();
    this.statusListeners.clear();
  }
}
