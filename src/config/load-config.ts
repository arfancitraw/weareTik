import fs from "node:fs";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import type { EventSourceMode } from "../connectors/event-source.js";

export interface ServerConfig {
  host: string;
  port: number;
  allowNonLocal: boolean;
}

export interface StorageConfig {
  dbPath: string;
}

export interface SourceConfig {
  mode: EventSourceMode;
  replayFile: string;
  replayIntervalMs: number;
  tiktokUsername: string;
}

export interface FeatureFlagsConfig {
  webhooksEnabled: boolean;
  keystrokesEnabled: boolean;
  obsEnabled: boolean;
  chatbotEnabled: boolean;
  songQueueEnabled: boolean;
  presetsEnabled: boolean;
  gameBridgeEnabled: boolean;
  voicemodEnabled: boolean;
  streamerBotEnabled: boolean;
  streamDeckEnabled: boolean;
  tikfinityCompatEnabled: boolean;
}

export interface TikFinityCompatIntegrationConfig {
  host: string;
  port: number;
}

export interface VoicemodIntegrationConfig {
  bridgeUrl: string;
  timeoutMs: number;
  defaultVoiceId: string;
}

export interface StreamerBotIntegrationConfig {
  wsUrl: string;
  timeoutMs: number;
  actionAllowlist: string[];
}

export interface StreamDeckIntegrationConfig {
  bridgeMode: "ws_hub" | "webhook";
  allowLanBind: boolean;
  rateLimitPerSec: number;
  webhookUrl: string;
}

export interface GameBridgeIntegrationConfig {
  target: "minecraft" | "gta5" | "roblox" | "custom";
  relayUrl: string;
  allowedHosts: string[];
  timeoutMs: number;
  maxActionsPerMinute: number;
}

export interface PresetsIntegrationConfig {
  enabled: boolean;
  presetsDir: string;
  activePreset: string;
  allowRuntimeSwitch: boolean;
}

export interface IntegrationsConfig {
  webhookAllowedHosts: string[];
  webhookTimeoutMs: number;
  webhookMaxRetries: number;
  keystrokeAllowedKeys: string[];
  keystrokeRateLimitMs: number;
  keystrokeMaxHoldMs: number;
  keystrokeMaxActionsPerMinute: number;
  obsWsUrl: string;
  obsAllowedScenes: string[];
  obsAllowedSources: string[];
  obsAllowedHotkeys: string[];
  obsPasswordEnv: string;
  obsTimeoutMs: number;
  chatbotAllowedCommands: string[];
  chatbotRateLimitMs: number;
  chatbotBlacklist: string[];
  pointsLevelBase: number;
  songQueueFile: string;
  songQueueMaxSize: number;
  songQueuePerUserLimit: number;
  presets: PresetsIntegrationConfig;
  gameBridge: GameBridgeIntegrationConfig;
  voicemod: VoicemodIntegrationConfig;
  streamerBot: StreamerBotIntegrationConfig;
  streamDeck: StreamDeckIntegrationConfig;
  tikfinityCompat: TikFinityCompatIntegrationConfig;
}

export interface AppConfig {
  configPath: string;
  server: ServerConfig;
  storage: StorageConfig;
  source: SourceConfig;
  features: FeatureFlagsConfig;
  integrations: IntegrationsConfig;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const VALID_SOURCE_MODES = new Set<EventSourceMode>([
  "replay",
  "mock",
  "tiktok-live",
]);

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function resolveConfigPath(argv: string[]): string {
  const configArgIndex = argv.indexOf("--config");
  if (configArgIndex !== -1) {
    const cliPath = argv[configArgIndex + 1];
    if (cliPath) {
      return path.resolve(cliPath);
    }
  }

  const envPath = process.env.WEARETIK_CONFIG;
  if (envPath && envPath.trim().length > 0) {
    return path.resolve(envPath.trim());
  }

  const localPath = path.resolve("config/rules.toml");
  if (fs.existsSync(localPath)) {
    return localPath;
  }

  return path.resolve("config/rules.example.toml");
}

function parseSourceModeOverride(argv: string[]): EventSourceMode | undefined {
  const idx = argv.indexOf("--source");
  if (idx !== -1) {
    const value = argv[idx + 1];
    if (value && VALID_SOURCE_MODES.has(value as EventSourceMode)) {
      return value as EventSourceMode;
    }
  }
  const envMode = process.env.WEARETIK_SOURCE;
  if (envMode && VALID_SOURCE_MODES.has(envMode as EventSourceMode)) {
    return envMode as EventSourceMode;
  }
  return undefined;
}

export function loadConfig(argv: string[] = process.argv.slice(2)): AppConfig {
  const configPath = resolveConfigPath(argv);
  if (!fs.existsSync(configPath)) {
    throw new Error(`Configuration file not found: ${configPath}`);
  }

  const rawText = fs.readFileSync(configPath, "utf8");
  const parsed = asObject(parseToml(rawText));

  const serverRaw = asObject(parsed.server);
  const storageRaw = asObject(parsed.storage);
  const sourceRaw = asObject(parsed.source);
  const featuresRaw = asObject(parsed.features);
  const integrationsRaw = asObject(parsed.integrations);

  const envHost = process.env.WEARETIK_HOST?.trim();
  const envPort = process.env.WEARETIK_PORT?.trim();
  const envDbPath = process.env.WEARETIK_DB_PATH?.trim();

  const host = envHost && envHost.length > 0 ? envHost : asString(serverRaw.host, "127.0.0.1");
  const allowNonLocal = asBoolean(serverRaw.allow_non_local, false);

  if (!LOOPBACK_HOSTS.has(host) && !allowNonLocal) {
    throw new Error(
      `Refusing to bind server to non-loopback host "${host}". Set allow_non_local = true explicitly to override.`,
    );
  }
  if (!LOOPBACK_HOSTS.has(host) && allowNonLocal) {
    console.warn(`[config] Warning: binding to non-loopback host "${host}" (allow_non_local = true).`);
  }

  const port = envPort ? Number.parseInt(envPort, 10) : asNumber(serverRaw.port, 3100);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid server port: ${port}. Must be an integer between 1 and 65535.`);
  }

  const dbPathRaw = envDbPath && envDbPath.length > 0
    ? envDbPath
    : asString(storageRaw.db_path, "./data/wearetik.sqlite");
  const dbPath = dbPathRaw === ":memory:" ? ":memory:" : path.resolve(dbPathRaw);
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const modeCandidate =
    parseSourceModeOverride(argv) ??
    (asString(sourceRaw.mode, "replay") as EventSourceMode);
  if (!VALID_SOURCE_MODES.has(modeCandidate)) {
    throw new Error(`Invalid source mode: "${modeCandidate}".`);
  }

  const replayIntervalMs = asNumber(sourceRaw.replay_interval_ms, 300);
  if (replayIntervalMs < 0) {
    throw new Error(`Invalid replay_interval_ms: ${replayIntervalMs}. Must be >= 0.`);
  }

  const webhookTimeoutMs = asNumber(integrationsRaw.webhook_timeout_ms, 5000);
  if (webhookTimeoutMs < 100) {
    throw new Error(`Invalid webhook_timeout_ms: ${webhookTimeoutMs}. Must be >= 100.`);
  }
  const webhookMaxRetries = asNumber(integrationsRaw.webhook_max_retries, 2);
  if (!Number.isInteger(webhookMaxRetries) || webhookMaxRetries < 0 || webhookMaxRetries > 5) {
    throw new Error(`Invalid webhook_max_retries: ${webhookMaxRetries}. Must be an integer between 0 and 5.`);
  }

  const obsWsUrl = asString(integrationsRaw.obs_ws_url, "ws://127.0.0.1:4455");
  if (!obsWsUrl.startsWith("ws://") && !obsWsUrl.startsWith("wss://")) {
    throw new Error(`Invalid obs_ws_url: "${obsWsUrl}". Must start with ws:// or wss://.`);
  }

  const obsTimeoutMs = asNumber(integrationsRaw.obs_timeout_ms, 3000);
  if (obsTimeoutMs < 100) {
    throw new Error(`Invalid obs_timeout_ms: ${obsTimeoutMs}. Must be >= 100.`);
  }

  const keystrokeRateLimitMs = Math.max(0, asNumber(integrationsRaw.keystroke_rate_limit_ms, 500));
  const keystrokeMaxHoldMs = Math.max(
    50,
    Math.min(5000, Math.round(asNumber(integrationsRaw.keystroke_max_hold_ms, 2000))),
  );
  const keystrokeMaxActionsPerMinute = Math.max(
    1,
    Math.round(asNumber(integrationsRaw.keystroke_max_actions_per_minute, 30)),
  );
  const chatbotRateLimitMs = Math.max(0, asNumber(integrationsRaw.chatbot_rate_limit_ms, 2000));

  const songQueueMaxSize = asNumber(integrationsRaw.song_queue_max_size, 50);
  if (!Number.isInteger(songQueueMaxSize) || songQueueMaxSize < 1) {
    throw new Error(`Invalid song_queue_max_size: ${songQueueMaxSize}. Must be an integer >= 1.`);
  }
  const songQueuePerUserLimit = asNumber(integrationsRaw.song_queue_per_user_limit, 3);
  if (!Number.isInteger(songQueuePerUserLimit) || songQueuePerUserLimit < 1) {
    throw new Error(`Invalid song_queue_per_user_limit: ${songQueuePerUserLimit}. Must be an integer >= 1.`);
  }
  const pointsLevelBase = asNumber(integrationsRaw.points_level_base, 100);
  if (!Number.isFinite(pointsLevelBase) || pointsLevelBase < 1) {
    throw new Error(`Invalid points_level_base: ${pointsLevelBase}. Must be >= 1.`);
  }
  const chatbotBlacklist = asStringArray(integrationsRaw.chatbot_blacklist);

  const webhookAllowedHosts = asStringArray(integrationsRaw.webhook_allowed_hosts).map((h) => {
    const normalized = h.toLowerCase();
    if (/\s/.test(normalized) || normalized.includes("://")) {
      throw new Error(`Invalid webhook_allowed_hosts entry: "${h}". Provide hostname or host:port only.`);
    }
    return normalized;
  });
  const keystrokeAllowedKeys = asStringArray(integrationsRaw.keystroke_allowed_keys);
  const obsAllowedScenes = asStringArray(integrationsRaw.obs_allowed_scenes);
  const obsAllowedSources = asStringArray(integrationsRaw.obs_allowed_sources);
  const obsAllowedHotkeys = asStringArray(integrationsRaw.obs_allowed_hotkeys);
  const obsPasswordEnv =
    typeof integrationsRaw.obs_password_env === "string"
      ? integrationsRaw.obs_password_env.trim()
      : "";
  const chatbotAllowedCommands = asStringArray(integrationsRaw.chatbot_allowed_commands).map((c) =>
    c.toLowerCase(),
  );
  const songQueueFile = path.resolve(
    asString(integrationsRaw.song_queue_file, "./data/song-queue.json"),
  );

  const presetsRaw = asObject(integrationsRaw.presets);
  const presetsEnabledFlag = asBoolean(featuresRaw.presets, false);
  const presetsIntegrationEnabled = asBoolean(presetsRaw.enabled, false);
  const presetsDir = path.resolve(
    asString(presetsRaw.presets_dir, "./config/presets"),
  );
  const activePreset = asString(presetsRaw.active_preset, "default");
  const allowRuntimeSwitch = asBoolean(presetsRaw.allow_runtime_switch, false);

  const gameBridgeRaw = asObject(integrationsRaw.game_bridge);
  const gameBridgeEnabled = asBoolean(
    featuresRaw.game_bridge ?? featuresRaw.game_bridge_enabled,
    false,
  );
  const gbTargetRaw = asString(gameBridgeRaw.target, "custom").toLowerCase();
  const gbTarget = (["minecraft", "gta5", "roblox", "custom"].includes(gbTargetRaw)
    ? gbTargetRaw
    : "custom") as "minecraft" | "gta5" | "roblox" | "custom";
  const gbRelayUrl = asString(gameBridgeRaw.relay_url, "http://127.0.0.1:4567/relay");
  if (gameBridgeEnabled) {
    let parsedGb: URL;
    try {
      parsedGb = new URL(gbRelayUrl);
    } catch {
      throw new Error(`Invalid game_bridge.relay_url: "${gbRelayUrl}"`);
    }
    if (parsedGb.protocol !== "http:" && parsedGb.protocol !== "https:") {
      throw new Error(`Unsafe game_bridge.relay_url scheme: "${parsedGb.protocol}"`);
    }
  }
  const gbAllowedHostsRaw = asStringArray(gameBridgeRaw.allowed_hosts).map((h) => h.toLowerCase());
  const gbAllowedHosts = gbAllowedHostsRaw.length > 0 ? gbAllowedHostsRaw : ["127.0.0.1", "localhost"];
  const gbTimeoutMs = Math.max(100, asNumber(gameBridgeRaw.timeout_ms, 3000));
  const gbMaxPerMin = Math.max(1, Math.round(asNumber(gameBridgeRaw.max_actions_per_minute, 30)));

  const voicemodRaw = asObject(integrationsRaw.voicemod);
  const voicemodEnabled = asBoolean(
    featuresRaw.voicemod ?? featuresRaw.voicemod_enabled,
    false,
  );
  const vmBridgeUrl = asString(voicemodRaw.bridge_url, "http://127.0.0.1:59129");
  if (voicemodEnabled) {
    const parsedVm = new URL(vmBridgeUrl);
    if (parsedVm.protocol !== "http:" && parsedVm.protocol !== "https:") {
      throw new Error(`Unsafe voicemod.bridge_url scheme: "${parsedVm.protocol}"`);
    }
  }
  const vmTimeoutMs = Math.max(100, asNumber(voicemodRaw.timeout_ms, 2000));
  const vmDefaultVoiceId = asString(voicemodRaw.default_voice_id, "clean");

  const sbRaw = asObject(integrationsRaw.streamer_bot);
  const streamerBotEnabled = asBoolean(
    featuresRaw.streamer_bot ?? featuresRaw.streamer_bot_enabled,
    false,
  );
  const sbWsUrl = asString(sbRaw.ws_url, "ws://127.0.0.1:8081");
  if (streamerBotEnabled && !sbWsUrl.startsWith("ws://") && !sbWsUrl.startsWith("wss://")) {
    throw new Error(`Unsafe streamer_bot.ws_url scheme: "${sbWsUrl}"`);
  }
  const sbTimeoutMs = Math.max(100, asNumber(sbRaw.timeout_ms, 3000));
  const sbActionAllowlist = asStringArray(sbRaw.action_allowlist);

  const sdRaw = asObject(integrationsRaw.stream_deck);
  const streamDeckEnabled = asBoolean(
    featuresRaw.stream_deck ?? featuresRaw.stream_deck_enabled,
    false,
  );
  const sdModeRaw = asString(sdRaw.bridge_mode, "ws_hub").toLowerCase();
  const sdBridgeMode = (sdModeRaw === "webhook" ? "webhook" : "ws_hub") as "ws_hub" | "webhook";
  const sdAllowLanBind = asBoolean(sdRaw.allow_lan_bind, false);
  const sdRateLimitPerSec = Math.max(1, Math.round(asNumber(sdRaw.rate_limit_per_sec, 5)));
  const sdWebhookUrl = asString(sdRaw.webhook_url, "http://127.0.0.1:4568/stream-deck");

  const tfRaw = asObject(integrationsRaw.tikfinity_compat);
  const tikfinityCompatEnabled = asBoolean(
    featuresRaw.tikfinity_compat ?? featuresRaw.tikfinity_compat_enabled,
    false,
  );
  const tfHost = asString(tfRaw.host, "127.0.0.1");
  const tfPort = asNumber(tfRaw.port, 21213);
  if (!Number.isInteger(tfPort) || tfPort < 1 || tfPort > 65535) {
    throw new Error(`Invalid tikfinity_compat.port: ${tfPort}`);
  }
  if (tikfinityCompatEnabled && !LOOPBACK_HOSTS.has(tfHost)) {
    throw new Error(`Refusing non-loopback tikfinity_compat.host "${tfHost}"`);
  }

  return {
    configPath,
    server: {
      host,
      port,
      allowNonLocal,
    },
    storage: {
      dbPath,
    },
    source: {
      mode: modeCandidate,
      replayFile: path.resolve(asString(sourceRaw.replay_file, "./fixtures/sample-stream.jsonl")),
      replayIntervalMs,
      tiktokUsername: typeof sourceRaw.tiktok_username === "string" ? sourceRaw.tiktok_username.trim() : "",
    },
    features: {
      webhooksEnabled: asBoolean(featuresRaw.webhooks_enabled ?? featuresRaw.webhook, false),
      keystrokesEnabled: asBoolean(featuresRaw.keystrokes_enabled ?? featuresRaw.keystroke, false),
      obsEnabled: asBoolean(featuresRaw.obs_enabled ?? featuresRaw.obs_websocket, false),
      chatbotEnabled: asBoolean(featuresRaw.chatbot_enabled ?? featuresRaw.chatbot, false),
      songQueueEnabled: asBoolean(featuresRaw.song_queue_enabled ?? featuresRaw.song_queue, false),
      presetsEnabled: presetsEnabledFlag,
      gameBridgeEnabled,
      voicemodEnabled,
      streamerBotEnabled,
      streamDeckEnabled,
      tikfinityCompatEnabled,
    },
    integrations: {
      webhookAllowedHosts,
      webhookTimeoutMs,
      webhookMaxRetries,
      keystrokeAllowedKeys,
      keystrokeRateLimitMs,
      keystrokeMaxHoldMs,
      keystrokeMaxActionsPerMinute,
      obsWsUrl,
      obsAllowedScenes,
      obsAllowedSources,
      obsAllowedHotkeys,
      obsPasswordEnv,
      obsTimeoutMs,
      chatbotAllowedCommands,
      chatbotRateLimitMs,
      chatbotBlacklist,
      pointsLevelBase,
      songQueueFile,
      songQueueMaxSize,
      songQueuePerUserLimit,
      presets: {
        enabled: presetsEnabledFlag && presetsIntegrationEnabled,
        presetsDir,
        activePreset,
        allowRuntimeSwitch,
      },
      gameBridge: {
        target: gbTarget,
        relayUrl: gbRelayUrl,
        allowedHosts: gbAllowedHosts,
        timeoutMs: gbTimeoutMs,
        maxActionsPerMinute: gbMaxPerMin,
      },
      voicemod: {
        bridgeUrl: vmBridgeUrl,
        timeoutMs: vmTimeoutMs,
        defaultVoiceId: vmDefaultVoiceId,
      },
      streamerBot: {
        wsUrl: sbWsUrl,
        timeoutMs: sbTimeoutMs,
        actionAllowlist: sbActionAllowlist,
      },
      streamDeck: {
        bridgeMode: sdBridgeMode,
        allowLanBind: sdAllowLanBind,
        rateLimitPerSec: sdRateLimitPerSec,
        webhookUrl: sdWebhookUrl,
      },
      tikfinityCompat: {
        host: tfHost,
        port: tfPort,
      },
    },
  };
}
