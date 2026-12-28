export type EventSourceMode = "replay" | "mock" | "tiktok-live";

export type LiveEventType =
  | "chat"
  | "like"
  | "follow"
  | "share"
  | "gift"
  | "join"
  | "subscribe"
  | "team_member"
  | "viewer_count"
  | "room_status";

export type ConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "error";

export interface LiveEventUser {
  userId: string;
  uniqueId: string;
  nickname: string;
  profilePictureUrl?: string;
  isModerator?: boolean;
  isSubscriber?: boolean;
  teamLevel?: number;
}

export interface LiveEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  type: LiveEventType;
  sessionId: string;
  timestamp: string;
  source: EventSourceMode | "simulate";
  user?: LiveEventUser;
  payload: TPayload;
}

export interface RoomStatusPayload {
  state: ConnectionState;
  attempt?: number;
  message?: string;
}

export const LIVE_EVENT_TYPES: readonly LiveEventType[] = [
  "chat",
  "like",
  "follow",
  "share",
  "gift",
  "join",
  "subscribe",
  "team_member",
  "viewer_count",
  "room_status",
] as const;

export function isLiveEventType(value: unknown): value is LiveEventType {
  return (
    typeof value === "string" &&
    (LIVE_EVENT_TYPES as readonly string[]).includes(value)
  );
}

export interface EventSource {
  readonly mode: EventSourceMode;
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatus(): ConnectionState;
  onEvent(handler: (event: LiveEvent) => void): () => void;
  onStatus(handler: (status: RoomStatusPayload) => void): () => void;
}
