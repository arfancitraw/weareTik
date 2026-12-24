import fs from "node:fs";
import path from "node:path";
import { parse as parseToml } from "smol-toml";

export type SnapshotPolicy = "preserve" | "restore" | "reset";

export interface PresetOverlaySnapshot {
  goals?: Record<string, Record<string, unknown>>;
  counters?: Record<string, Record<string, unknown>>;
  widgets?: Record<string, Record<string, unknown>>;
}

export interface PresetFeaturesOverride {
  webhooksEnabled?: boolean;
  keystrokesEnabled?: boolean;
  obsEnabled?: boolean;
  chatbotEnabled?: boolean;
  songQueueEnabled?: boolean;
}

export interface PresetBundle {
  version: "1.0";
  name: string;
  description?: string;
  rules: Array<Record<string, unknown>>;
  overlay?: PresetOverlaySnapshot;
  featuresOverride?: PresetFeaturesOverride;
  snapshotPolicy: SnapshotPolicy;
}

export interface PresetManagerOptions {
  presetsDir?: string;
  activePreset?: string;
  enabled?: boolean;
  allowRuntimeSwitch?: boolean;
  onActivate?: (preset: PresetBundle) => Promise<void> | void;
}

const VALID_SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const VALID_POLICIES = new Set<SnapshotPolicy>(["preserve", "restore", "reset"]);
const ALLOWED_FEATURE_KEYS = new Set([
  "webhooksEnabled",
  "keystrokesEnabled",
  "obsEnabled",
  "chatbotEnabled",
  "songQueueEnabled",
]);

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asSnapshotRecord(
  value: unknown,
): Record<string, Record<string, unknown>> | undefined {
  const obj = asObject(value);
  if (!obj) return undefined;
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(obj)) {
    const inner = asObject(v);
    if (!inner) return undefined;
    out[k] = inner;
  }
  return out;
}

function normalizeFeaturesOverride(raw: unknown): {
  ok: true;
  value?: PresetFeaturesOverride;
} | {
  ok: false;
  error: string;
} {
  if (raw === undefined) return { ok: true, value: undefined };
  const obj = asObject(raw);
  if (!obj) {
    return { ok: false, error: "featuresOverride must be an object" };
  }

  const keyMap: Record<string, keyof PresetFeaturesOverride> = {
    webhooksEnabled: "webhooksEnabled",
    webhooks_enabled: "webhooksEnabled",
    keystrokesEnabled: "keystrokesEnabled",
    keystrokes_enabled: "keystrokesEnabled",
    obsEnabled: "obsEnabled",
    obs_enabled: "obsEnabled",
    chatbotEnabled: "chatbotEnabled",
    chatbot_enabled: "chatbotEnabled",
    songQueueEnabled: "songQueueEnabled",
    song_queue_enabled: "songQueueEnabled",
  };

  const out: PresetFeaturesOverride = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "host" || k === "allow_non_local" || k === "allowNonLocal") {
      return {
        ok: false,
        error: `featuresOverride cannot override loopback boundary key "${k}"`,
      };
    }
    const mapped = keyMap[k];
    if (!mapped || !ALLOWED_FEATURE_KEYS.has(mapped)) {
      return { ok: false, error: `Unsupported featuresOverride key "${k}"` };
    }
    if (typeof v !== "boolean") {
      return { ok: false, error: `featuresOverride.${k} must be a boolean` };
    }
    out[mapped] = v;
  }
  return { ok: true, value: out };
}

export function isValidPresetSlug(name: string): boolean {
  return VALID_SLUG.test(name);
}

export class PresetManager {
  private readonly presetsDir: string;
  private readonly enabled: boolean;
  private readonly allowRuntimeSwitch: boolean;
  private readonly onActivate?: (preset: PresetBundle) => Promise<void> | void;
  private activePreset: string;

  constructor(options: PresetManagerOptions = {}) {
    this.presetsDir = path.resolve(options.presetsDir ?? "./config/presets");
    this.enabled = options.enabled ?? false;
    this.allowRuntimeSwitch = options.allowRuntimeSwitch ?? false;
    this.activePreset = options.activePreset ?? "default";
    this.onActivate = options.onActivate;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  canRuntimeSwitch(): boolean {
    return this.enabled && this.allowRuntimeSwitch;
  }

  getActivePresetName(): string {
    return this.activePreset;
  }

  private resolveContainedPath(name: string, ext: ".toml" | ".json"): string {
    if (!isValidPresetSlug(name)) {
      throw new Error(`Invalid preset name: "${name}"`);
    }
    const rootReal = fs.existsSync(this.presetsDir)
      ? fs.realpathSync(this.presetsDir)
      : path.resolve(this.presetsDir);
    const candidate = path.resolve(rootReal, `${name}${ext}`);

    if (!candidate.startsWith(rootReal + path.sep)) {
      throw new Error(`Preset path escapes presets directory: "${name}"`);
    }

    if (fs.existsSync(candidate)) {
      const stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink()) {
        const realTarget = fs.realpathSync(candidate);
        if (!realTarget.startsWith(rootReal + path.sep)) {
          throw new Error(`Symlink target escapes presets directory: "${name}"`);
        }
      }
    }

    return candidate;
  }

  private findPresetFile(name: string): { filePath: string; format: "toml" | "json" } | null {
    if (!isValidPresetSlug(name)) {
      throw new Error(`Invalid preset name: "${name}"`);
    }
    const jsonPath = this.resolveContainedPath(name, ".json");
    if (fs.existsSync(jsonPath)) return { filePath: jsonPath, format: "json" };
    const tomlPath = this.resolveContainedPath(name, ".toml");
    if (fs.existsSync(tomlPath)) return { filePath: tomlPath, format: "toml" };
    return null;
  }

  listPresets(): string[] {
    if (!fs.existsSync(this.presetsDir)) return [];
    const rootReal = fs.realpathSync(this.presetsDir);
    const names = new Set<string>();

    for (const entry of fs.readdirSync(rootReal, { withFileTypes: true })) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (ext !== ".toml" && ext !== ".json") continue;
      const base = path.basename(entry.name, ext);
      if (!isValidPresetSlug(base)) continue;
      if (entry.isSymbolicLink()) {
        try {
          const target = fs.realpathSync(path.join(rootReal, entry.name));
          if (!target.startsWith(rootReal + path.sep)) continue;
        } catch {
          continue;
        }
      }
      names.add(base);
    }

    return [...names].sort();
  }

  validatePreset(bundle: unknown):
    | { ok: true; preset: PresetBundle }
    | { ok: false; errors: string[] } {
    const errors: string[] = [];
    const obj = asObject(bundle);
    if (!obj) {
      return { ok: false, errors: ["Preset bundle must be an object"] };
    }

    if (obj.version !== "1.0") {
      errors.push('version must be "1.0"');
    }

    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!isValidPresetSlug(name)) {
      errors.push("name must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$");
    }

    const rawPolicy = obj.snapshotPolicy ?? obj.snapshot_policy ?? "preserve";
    if (typeof rawPolicy !== "string" || !VALID_POLICIES.has(rawPolicy as SnapshotPolicy)) {
      errors.push('snapshotPolicy must be "preserve", "restore", or "reset"');
    }

    if (!Array.isArray(obj.rules)) {
      errors.push("rules must be an array");
    } else {
      for (let i = 0; i < obj.rules.length; i += 1) {
        if (!asObject(obj.rules[i])) {
          errors.push(`rules[${i}] must be an object`);
        }
      }
    }

    let overlay: PresetOverlaySnapshot | undefined;
    if (obj.overlay !== undefined) {
      const ov = asObject(obj.overlay);
      if (!ov) {
        errors.push("overlay must be an object");
      } else {
        const goals = ov.goals !== undefined ? asSnapshotRecord(ov.goals) : undefined;
        const counters = ov.counters !== undefined ? asSnapshotRecord(ov.counters) : undefined;
        const widgets = ov.widgets !== undefined ? asSnapshotRecord(ov.widgets) : undefined;
        if (ov.goals !== undefined && !goals) errors.push("overlay.goals must map IDs to objects");
        if (ov.counters !== undefined && !counters) errors.push("overlay.counters must map IDs to objects");
        if (ov.widgets !== undefined && !widgets) errors.push("overlay.widgets must map IDs to objects");
        overlay = { goals, counters, widgets };
      }
    }

    const featuresCheck = normalizeFeaturesOverride(
      obj.featuresOverride ?? obj.features_override,
    );
    if (!featuresCheck.ok) {
      errors.push(featuresCheck.error);
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    return {
      ok: true,
      preset: {
        version: "1.0",
        name,
        description: typeof obj.description === "string" ? obj.description : undefined,
        rules: obj.rules as Array<Record<string, unknown>>,
        overlay,
        featuresOverride: featuresCheck.ok ? featuresCheck.value : undefined,
        snapshotPolicy: rawPolicy as SnapshotPolicy,
      },
    };
  }

  loadPreset(name: string): PresetBundle {
    const found = this.findPresetFile(name);
    if (!found) {
      throw new Error(`Preset not found: "${name}"`);
    }

    const rawText = fs.readFileSync(found.filePath, "utf8");
    const parsed = found.format === "toml" ? parseToml(rawText) : JSON.parse(rawText);
    const validated = this.validatePreset(parsed);
    if (!validated.ok) {
      throw new Error(`Invalid preset "${name}": ${validated.errors.join("; ")}`);
    }
    return validated.preset;
  }

  exportPreset(name: string): PresetBundle {
    return this.loadPreset(name);
  }

  importPreset(
    bundle: unknown,
    options: { overwrite?: boolean } = {},
  ): { imported: boolean; name?: string; errors?: string[] } {
    if (!this.canRuntimeSwitch()) {
      return { imported: false, errors: ["presets_disabled"] };
    }

    const validated = this.validatePreset(bundle);
    if (!validated.ok) {
      return { imported: false, errors: validated.errors };
    }

    const { preset } = validated;
    fs.mkdirSync(this.presetsDir, { recursive: true });
    const targetPath = this.resolveContainedPath(preset.name, ".json");
    if (fs.existsSync(targetPath) && !options.overwrite) {
      return { imported: false, name: preset.name, errors: ["preset_already_exists"] };
    }

    const tmpPath = `${targetPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(preset, null, 2), "utf8");
    fs.renameSync(tmpPath, targetPath);

    return { imported: true, name: preset.name };
  }

  async activatePreset(
    name: string,
  ): Promise<{ activated: boolean; activePreset: string; errors?: string[] }> {
    if (!this.canRuntimeSwitch()) {
      return {
        activated: false,
        activePreset: this.activePreset,
        errors: ["presets_disabled"],
      };
    }

    let preset: PresetBundle;
    try {
      preset = this.loadPreset(name);
    } catch (err) {
      return {
        activated: false,
        activePreset: this.activePreset,
        errors: [err instanceof Error ? err.message : String(err)],
      };
    }

    const previousPreset = this.activePreset;
    try {
      await this.onActivate?.(preset);
      this.activePreset = preset.name;
      return { activated: true, activePreset: this.activePreset };
    } catch (err) {
      this.activePreset = previousPreset;
      return {
        activated: false,
        activePreset: previousPreset,
        errors: [err instanceof Error ? err.message : String(err)],
      };
    }
  }
}
