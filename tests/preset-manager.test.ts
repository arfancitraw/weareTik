import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import WebSocket from "ws";
import { loadConfig } from "../src/config/load-config.js";
import {
  PresetManager,
  isValidPresetSlug,
  type PresetBundle,
} from "../src/config/preset-manager.js";
import { LocalHttpServer } from "../src/server/http-server.js";
import { WsHub } from "../src/server/ws-hub.js";
import { SqliteStore } from "../src/storage/sqlite.db.js";

describe("PresetManager & Preset HTTP/WS integration", () => {
  let tmpDir: string;
  let presetsDir: string;
  let store: SqliteStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wearetik-presets-"));
    presetsDir = path.join(tmpDir, "presets");
    fs.mkdirSync(presetsDir, { recursive: true });
    fs.copyFileSync(
      path.resolve("config/presets/default.toml"),
      path.join(presetsDir, "default.toml"),
    );
    store = new SqliteStore(":memory:");
    store.createSession("sess-preset", "replay");
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("keeps presets disabled by default in loadConfig()", () => {
    const cfg = loadConfig([]);
    assert.equal(cfg.features.presetsEnabled, false);
    assert.equal(cfg.integrations.presets.enabled, false);
    assert.equal(cfg.integrations.presets.allowRuntimeSwitch, false);
    assert.equal(cfg.integrations.presets.activePreset, "default");
  });

  it("lists, loads, imports, and exports presets with atomic round-trip", () => {
    const manager = new PresetManager({
      presetsDir,
      enabled: true,
      allowRuntimeSwitch: true,
    });

    assert.deepEqual(manager.listPresets(), ["default"]);
    const basePreset = manager.loadPreset("default");
    assert.equal(basePreset.version, "1.0");
    assert.equal(basePreset.name, "default");

    const custom: PresetBundle = {
      version: "1.0",
      name: "gaming-night",
      description: "High energy gaming layout",
      snapshotPolicy: "restore",
      rules: [
        { id: "r-gift", name: "Big Gift", enabled: true, trigger: { type: "gift" }, actions: [] },
      ],
      overlay: {
        goals: { diamonds: { current: 25, target: 200 } },
        counters: { wins: { label: "Wins", value: 4 } },
      },
    };

    const imported = manager.importPreset(custom);
    assert.equal(imported.imported, true);
    assert.deepEqual(manager.listPresets(), ["default", "gaming-night"]);

    const exported = manager.exportPreset("gaming-night");
    assert.deepEqual(exported.name, "gaming-night");
    assert.equal(exported.snapshotPolicy, "restore");
    assert.equal(exported.overlay?.goals?.diamonds?.target, 200);

    // Duplicate import without overwrite fails safely
    assert.equal(manager.importPreset(custom).imported, false);
    assert.equal(manager.importPreset(custom, { overwrite: true }).imported, true);
  });

  it("rejects invalid schemas, loopback overrides, and path traversal", async () => {
    assert.equal(isValidPresetSlug("../evil"), false);
    assert.equal(isValidPresetSlug("sub/preset"), false);
    assert.equal(isValidPresetSlug("valid_preset-01"), true);

    const manager = new PresetManager({
      presetsDir,
      enabled: true,
      allowRuntimeSwitch: true,
    });

    assert.throws(() => manager.loadPreset("../package"), /Invalid preset name/);

    const badOverride = manager.importPreset({
      version: "1.0",
      name: "bad-host",
      snapshotPolicy: "preserve",
      rules: [],
      featuresOverride: { allow_non_local: true },
    });
    assert.equal(badOverride.imported, false);
    assert.ok(badOverride.errors?.some((e) => e.includes("loopback")));

    const badSchema = manager.importPreset({
      version: "2.0",
      name: "bad-ver",
      rules: "not-an-array",
    });
    assert.equal(badSchema.imported, false);

    // Activation failure must roll back and keep previous active preset
    const rollbackManager = new PresetManager({
      presetsDir,
      enabled: true,
      allowRuntimeSwitch: true,
      activePreset: "default",
      onActivate: async () => {
        throw new Error("activation exploded");
      },
    });
    const failed = await rollbackManager.activatePreset("default");
    assert.equal(failed.activated, false);
    assert.equal(rollbackManager.getActivePresetName(), "default");
  });

  it("blocks mutation when disabled or allowRuntimeSwitch = false", async () => {
    const disabled = new PresetManager({
      presetsDir,
      enabled: false,
      allowRuntimeSwitch: false,
    });

    assert.deepEqual(
      disabled.importPreset({ version: "1.0", name: "x", snapshotPolicy: "preserve", rules: [] }).errors,
      ["presets_disabled"],
    );
    const act = await disabled.activatePreset("default");
    assert.equal(act.activated, false);
    assert.deepEqual(act.errors, ["presets_disabled"]);
  });

  it("serves preset HTTP routes and broadcasts snapshot updates over WsHub", async () => {
    let wsHub: WsHub | null = null;
    const manager = new PresetManager({
      presetsDir,
      enabled: true,
      allowRuntimeSwitch: true,
      onActivate: (preset) => {
        wsHub?.broadcastPresetChanged(preset.name, preset.overlay, preset.snapshotPolicy);
      },
    });

    const port = 3699;
    const server = new LocalHttpServer({
      host: "127.0.0.1",
      port,
      sessionId: "sess-preset",
      sourceMode: "replay",
      publicDir: path.resolve("public"),
      startedAtMs: Date.now(),
      getConnectionState: () => "connected",
      getWsClientCount: () => wsHub?.getClientCount() ?? 0,
      onSimulateEvent: () => {},
      onPresetsList: () => ({
        enabled: manager.isEnabled(),
        activePreset: manager.getActivePresetName(),
        presets: manager.listPresets(),
      }),
      onPresetActivate: (name) => manager.activatePreset(name),
      onPresetImport: (preset, overwrite) => manager.importPreset(preset, { overwrite }),
      onPresetExport: (name) => {
        try {
          return {
            ok: true,
            preset: manager.exportPreset(name) as unknown as Record<string, unknown>,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const status = message.includes("Invalid preset name") ? 400 : 404;
          return { ok: false, status, error: message };
        }
      },
    });
    wsHub = new WsHub(server.server, "sess-preset");
    await server.listen();

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const frames: Array<{ type: string; data?: Record<string, unknown> }> = [];
      ws.on("message", (d) => frames.push(JSON.parse(d.toString())));
      await new Promise<void>((res, rej) => {
        ws.once("open", () => res());
        ws.once("error", rej);
      });

      const listRes = await fetch(`http://127.0.0.1:${port}/api/presets`);
      assert.equal(listRes.status, 200);

      const importRes = await fetch(`http://127.0.0.1:${port}/api/presets/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preset: {
            version: "1.0",
            name: "cozy-stream",
            snapshotPolicy: "restore",
            rules: [],
            overlay: {
              goals: { main: { current: 10, target: 50 } },
              counters: { tea: { label: "Tea", value: 2 } },
            },
          },
        }),
      });
      assert.equal(importRes.status, 201);

      const exportRes = await fetch(`http://127.0.0.1:${port}/api/presets/cozy-stream/export`);
      assert.equal(exportRes.status, 200);

      const badExportRes = await fetch(`http://127.0.0.1:${port}/api/presets/..%2Fsecret/export`);
      assert.equal(badExportRes.status, 400);

      const activateRes = await fetch(`http://127.0.0.1:${port}/api/presets/activate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "cozy-stream" }),
      });
      assert.equal(activateRes.status, 200);

      await new Promise((r) => setTimeout(r, 100));
      ws.close();

      const types = frames.map((f) => f.type);
      assert.ok(types.includes("overlay:goal_update"));
      assert.ok(types.includes("overlay:counter_update"));
      assert.ok(types.includes("overlay:widget_state"));
    } finally {
      await wsHub.close();
      await server.close();
    }
  });
});
