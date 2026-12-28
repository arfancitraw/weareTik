import crypto from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AudioActionHandler } from "./actions/audio.action.js";
import { ChatbotActionHandler } from "./actions/chatbot.action.js";
import { GameBridgeActionHandler } from "./actions/game-bridge.action.js";
import { KeystrokeActionHandler } from "./actions/keystroke.action.js";
import { ObsActionHandler } from "./actions/obs.action.js";
import { OverlayActionHandler } from "./actions/overlay.action.js";
import { SongQueueActionHandler } from "./actions/song-queue.action.js";
import { TtsActionHandler } from "./actions/tts.action.js";
import { VoicemodActionHandler } from "./actions/voicemod.action.js";
import { WebhookActionHandler } from "./actions/webhook.action.js";
import { loadConfig, type AppConfig } from "./config/load-config.js";
import { PresetManager } from "./config/preset-manager.js";
import type { EventSource, LiveEvent } from "./connectors/event-source.js";
import { ReplayAdapter } from "./connectors/replay.adapter.js";
import { TikTokLiveAdapter } from "./connectors/tiktok-live.adapter.js";
import { ActionQueue } from "./engine/action-queue.js";
import { EventBus } from "./engine/event-bus.js";
import { RuleEngine, type ActionJob, type RuleDefinition } from "./engine/rule-engine.js";
import { StreamDeckBridge } from "./integrations/stream-deck.bridge.js";
import { StreamerBotBridge } from "./integrations/streamer-bot.bridge.js";
import { TikFinityCompatWsServer } from "./integrations/tikfinity-compat.ws.js";
import { LocalHttpServer } from "./server/http-server.js";
import { WsHub } from "./server/ws-hub.js";
import { SqliteStore } from "./storage/sqlite.db.js";

function computeEventPoints(event: LiveEvent): number {
  switch (event.type) {
    case "chat":
      return 1;
    case "like":
      return Math.max(1, Math.min(20, Math.floor(Number(event.payload.likeCount ?? 1) / 5) || 1));
    case "follow":
      return 10;
    case "share":
      return 5;
    case "gift": {
      if (event.payload.repeatEnd === false) return 0;
      const diamonds = Number(event.payload.diamondCount ?? 0);
      const repeat = Number(event.payload.repeatCount ?? 1);
      return Number.isFinite(diamonds) && Number.isFinite(repeat) && diamonds > 0
        ? Math.max(1, Math.floor(diamonds * repeat * 2))
        : 0;
    }
    default:
      return 0;
  }
}

export interface WeareTikDaemon {
  readonly sessionId: string;
  readonly config: AppConfig;
  readonly store: SqliteStore;
  readonly eventBus: EventBus;
  readonly ruleEngine: RuleEngine;
  readonly actionQueue: ActionQueue;
  readonly wsHub: WsHub;
  readonly httpServer: LocalHttpServer;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createDaemon(config: AppConfig): WeareTikDaemon {
  const startedAtMs = Date.now();
  const sessionId = `sess-${crypto.randomUUID()}`;

  const store = new SqliteStore(config.storage.dbPath);
  store.createSession(sessionId, config.source.mode, {
    configPath: config.configPath,
    host: config.server.host,
    port: config.server.port,
  });

  const eventBus = new EventBus();
  const publicDir = path.resolve("public");
  const ruleEngine = new RuleEngine({ cooldownStore: store });

  const audioHandler = new AudioActionHandler();
  const ttsHandler = new TtsActionHandler();
  const webhookHandler = new WebhookActionHandler({
    enabled: config.features.webhooksEnabled,
    allowedHosts: config.integrations.webhookAllowedHosts,
    timeoutMs: config.integrations.webhookTimeoutMs,
    maxRetries: config.integrations.webhookMaxRetries,
  });
  const keystrokeHandler = new KeystrokeActionHandler({
    enabled: config.features.keystrokesEnabled,
    allowedKeys: config.integrations.keystrokeAllowedKeys,
    rateLimitMs: config.integrations.keystrokeRateLimitMs,
    maxHoldMs: config.integrations.keystrokeMaxHoldMs,
    maxActionsPerMinute: config.integrations.keystrokeMaxActionsPerMinute,
  });
  const obsHandler = new ObsActionHandler({
    enabled: config.features.obsEnabled,
    allowedScenes: config.integrations.obsAllowedScenes,
    allowedSources: config.integrations.obsAllowedSources,
    allowedHotkeys: config.integrations.obsAllowedHotkeys,
    timeoutMs: config.integrations.obsTimeoutMs,
  });
  const chatbotHandler = new ChatbotActionHandler({
    enabled: config.features.chatbotEnabled,
    allowedCommands: config.integrations.chatbotAllowedCommands,
    blacklist: config.integrations.chatbotBlacklist,
    rateLimitMs: config.integrations.chatbotRateLimitMs,
  });
  const songQueueHandler = new SongQueueActionHandler({
    enabled: config.features.songQueueEnabled,
    sqliteStore: store,
    maxSize: config.integrations.songQueueMaxSize,
    perUserLimit: config.integrations.songQueuePerUserLimit,
  });
  const gameBridgeHandler = new GameBridgeActionHandler({
    enabled: config.features.gameBridgeEnabled,
    target: config.integrations.gameBridge.target,
    relayUrl: config.integrations.gameBridge.relayUrl,
    allowedHosts: config.integrations.gameBridge.allowedHosts,
    timeoutMs: config.integrations.gameBridge.timeoutMs,
    maxActionsPerMinute: config.integrations.gameBridge.maxActionsPerMinute,
  });
  const voicemodHandler = new VoicemodActionHandler({
    enabled: config.features.voicemodEnabled,
    bridgeUrl: config.integrations.voicemod.bridgeUrl,
    timeoutMs: config.integrations.voicemod.timeoutMs,
    defaultVoiceId: config.integrations.voicemod.defaultVoiceId,
  });
  const streamerBotBridge = new StreamerBotBridge({
    enabled: config.features.streamerBotEnabled,
    wsUrl: config.integrations.streamerBot.wsUrl,
    timeoutMs: config.integrations.streamerBot.timeoutMs,
    actionAllowlist: config.integrations.streamerBot.actionAllowlist,
  });
  const tikfinityCompat = new TikFinityCompatWsServer({
    enabled: config.features.tikfinityCompatEnabled,
    host: config.integrations.tikfinityCompat.host,
    port: config.integrations.tikfinityCompat.port,
  });

  let wsHub: WsHub | null = null;
  let overlayHandler: OverlayActionHandler | null = null;
  let streamDeckBridge: StreamDeckBridge | null = null;

  const actionQueue = new ActionQueue({
    handler: async (job: ActionJob) => {
      switch (job.actionType) {
        case "alert_show":
        case "goal_update":
        case "counter_update":
        case "widget_state":
          overlayHandler?.handle(job);
          break;
        case "sound_play":
          await audioHandler.handle(job);
          break;
        case "tts_speak":
          await ttsHandler.handle(job);
          break;
        case "webhook_post":
          await webhookHandler.handle(job);
          break;
        case "keystroke_send":
          await keystrokeHandler.handle(job);
          break;
        case "obs_action":
          await obsHandler.handle(job);
          break;
        case "chat_reply":
          await chatbotHandler.handle(job);
          break;
        case "song_enqueue":
          songQueueHandler.handle(job);
          break;
        case "game_bridge_action":
          await gameBridgeHandler.handle(job);
          break;
        case "voicemod_action":
          await voicemodHandler.handle(job);
          break;
        case "streamer_bot_action":
          await streamerBotBridge.dispatchAction(job);
          break;
        case "stream_deck_trigger":
          await streamDeckBridge?.emitTrigger(
            String(job.payload.buttonId ?? job.ruleId),
            job.payload,
          );
          break;
        default:
          break;
      }
    },
    onError: (err, job) => {
      console.warn(`[action-queue] Job "${job.jobId}" (${job.actionType}) failed:`, err);
    },
  });

  const presetManager = new PresetManager({
    presetsDir: config.integrations.presets.presetsDir,
    activePreset: config.integrations.presets.activePreset,
    enabled: config.integrations.presets.enabled,
    allowRuntimeSwitch: config.integrations.presets.allowRuntimeSwitch,
    onActivate: (preset) => {
      ruleEngine.setRules(preset.rules as unknown as RuleDefinition[]);
      wsHub?.broadcastPresetChanged(preset.name, preset.overlay, preset.snapshotPolicy);
    },
  });

  // Load initial rules from active preset if available
  try {
    const initialPreset = presetManager.loadPreset(config.integrations.presets.activePreset);
    ruleEngine.setRules(initialPreset.rules as unknown as RuleDefinition[]);
  } catch {
    // Non-fatal if preset file is absent
  }

  let activeAdapter: EventSource =
    config.source.mode === "tiktok-live"
      ? new TikTokLiveAdapter({
          username: config.source.tiktokUsername,
          sessionId,
          giftCache: store,
        })
      : new ReplayAdapter({
          filePath: config.source.replayFile,
          sessionId,
          intervalMs: config.source.replayIntervalMs,
        });

  let unsubAdapterEvent: () => void = () => {};
  let unsubAdapterStatus: () => void = () => {};

  const attachAdapter = (adapter: EventSource): void => {
    unsubAdapterEvent();
    unsubAdapterStatus();
    activeAdapter = adapter;
    unsubAdapterEvent = adapter.onEvent((event) => eventBus.emitEvent(event));
    unsubAdapterStatus = adapter.onStatus((status) => eventBus.emitStatus(status));
  };

  const httpServer = new LocalHttpServer({
    host: config.server.host,
    port: config.server.port,
    sessionId,
    sourceMode: config.source.mode,
    publicDir,
    startedAtMs,
    getConnectionState: () => wsHub?.getConnectionState() ?? activeAdapter.getStatus(),
    getWsClientCount: () => wsHub?.getClientCount() ?? 0,
    onSimulateEvent: (event) => {
      eventBus.emitEvent(event);
    },
    getSessionSummary: () =>
      store.getSessionSummary(sessionId) as unknown as Record<string, unknown> | null,
    onConnectorStart: async (username) => {
      await activeAdapter.stop();
      if (username) {
        const liveAdapter = new TikTokLiveAdapter({
          username,
          sessionId,
          giftCache: store,
        });
        attachAdapter(liveAdapter);
        await liveAdapter.start(username);
        return {
          started: true,
          username: liveAdapter.getUsername(),
          status: liveAdapter.getStatus(),
        };
      }
      await activeAdapter.start();
      return { started: true, status: activeAdapter.getStatus() };
    },
    onConnectorStop: async () => {
      await activeAdapter.stop();
      return { stopped: true, status: activeAdapter.getStatus() };
    },
    onPresetsList: () => ({
      enabled: presetManager.isEnabled(),
      activePreset: presetManager.getActivePresetName(),
      presets: presetManager.listPresets(),
    }),
    onPresetActivate: (name) => presetManager.activatePreset(name),
    onPresetImport: (preset, overwrite) => presetManager.importPreset(preset, { overwrite }),
    onPresetExport: (name) => {
      if (!presetManager.isEnabled()) {
        return { ok: false, status: 403, error: "Presets feature is disabled" };
      }
      try {
        return {
          ok: true,
          preset: presetManager.exportPreset(name) as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, status: message.includes("Invalid") ? 400 : 404, error: message };
      }
    },
    onPointsList: (limit) => store.getTopViewers(limit),
    onPointsGet: (uniqueId) =>
      store.getViewerPointsByUniqueId(uniqueId) as unknown as Record<string, unknown> | null,
    onSongsList: () => songQueueHandler.list(),
    onSongSkip: (id) => songQueueHandler.skip(id),
    onSongsClear: () => songQueueHandler.clear(),
    getQueueStats: () => actionQueue.getStats() as unknown as Record<string, unknown>,
    onQueuePause: () => {
      actionQueue.pause();
      return actionQueue.getStats() as unknown as Record<string, unknown>;
    },
    onQueueResume: () => {
      actionQueue.resume();
      return actionQueue.getStats() as unknown as Record<string, unknown>;
    },
    onQueueClear: () => ({ cleared: actionQueue.clear() }),
    getConfigStatus: () => ({
      host: config.server.host,
      port: config.server.port,
      sourceMode: config.source.mode,
      features: config.features,
      tikfinityCompat: {
        enabled: config.features.tikfinityCompatEnabled,
        host: config.integrations.tikfinityCompat.host,
        port: config.integrations.tikfinityCompat.port,
        clients: tikfinityCompat.getClientCount(),
      },
    }),
  });

  wsHub = new WsHub(httpServer.server, sessionId);
  overlayHandler = new OverlayActionHandler(wsHub);
  streamDeckBridge = new StreamDeckBridge({
    enabled: config.features.streamDeckEnabled,
    bridgeMode: config.integrations.streamDeck.bridgeMode,
    allowLanBind: config.integrations.streamDeck.allowLanBind,
    rateLimitPerSec: config.integrations.streamDeck.rateLimitPerSec,
    webhookUrl: config.integrations.streamDeck.webhookUrl,
    wsBroadcaster: wsHub,
  });

  attachAdapter(activeAdapter);

  const unsubEventPipeline = eventBus.onEvent((event) => {
    store.insertEvent(event);
    if (event.user?.userId) {
      const delta = computeEventPoints(event);
      if (delta > 0) {
        store.awardPoints({
          eventId: event.eventId,
          userId: event.user.userId,
          uniqueId: event.user.uniqueId,
          nickname: event.user.nickname,
          delta,
          levelBase: config.integrations.pointsLevelBase,
        });
      }
    }
    const evalResult = ruleEngine.evaluate(event);
    for (const job of evalResult.jobs) {
      actionQueue.enqueue(job);
    }
    wsHub?.broadcastEvent(event);
    tikfinityCompat.broadcastLiveEvent(event);
  });

  const unsubStatusWs = eventBus.onStatus((status) => {
    wsHub?.broadcastStatus(status);
  });

  let stopped = false;

  return {
    sessionId,
    config,
    store,
    eventBus,
    ruleEngine,
    actionQueue,
    wsHub,
    httpServer,
    async start() {
      await httpServer.listen();
      await tikfinityCompat.start();
      await activeAdapter.start();
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      await activeAdapter.stop();
      unsubAdapterEvent();
      unsubAdapterStatus();
      unsubEventPipeline();
      unsubStatusWs();
      eventBus.clear();

      actionQueue.clear();
      voicemodHandler.dispose();
      await streamerBotBridge.stop();
      await tikfinityCompat.close();
      await wsHub.close();
      await httpServer.close();

      store.endSession(sessionId);
      store.close();
    },
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const daemon = createDaemon(config);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[weareTik] Received ${signal}, shutting down cleanly...`);
    await daemon.stop();
    console.log("[weareTik] Shutdown complete.");
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await daemon.start();
  const baseUrl = `http://${config.server.host}:${config.server.port}`;
  console.log(`[weareTik] Session ${daemon.sessionId} started`);
  console.log(`[weareTik] Config: ${config.configPath}`);
  console.log(`[weareTik] SQLite: ${config.storage.dbPath}`);
  console.log(`[weareTik] Health: ${baseUrl}/health`);
  console.log(`[weareTik] Dashboard: ${baseUrl}/dashboard`);
  console.log(`[weareTik] Simulate: POST ${baseUrl}/api/simulate`);
  console.log(`[weareTik] Overlays: ${baseUrl}/overlays/alerts.html | ${baseUrl}/overlays/goals.html`);
  console.log(`[weareTik] WebSocket: ws://${config.server.host}:${config.server.port}/ws`);
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error("[weareTik] Fatal startup error:", err);
    process.exit(1);
  });
}
