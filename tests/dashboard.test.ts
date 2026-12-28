import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config/load-config.js";
import { createDaemon } from "../src/index.js";

describe("Local Web Control Dashboard & Config Status (Issue #14)", () => {
  it("serves /dashboard, assets, / redirect, /api/config/status, and blocks traversal", async () => {
    const baseCfg = loadConfig([]);
    const port = 3999;
    const daemon = createDaemon({
      ...baseCfg,
      server: { host: "127.0.0.1", port, allowNonLocal: false },
      storage: { dbPath: ":memory:" },
      source: { ...baseCfg.source, mode: "replay", replayIntervalMs: 0 },
    });

    await daemon.start();
    try {
      const rootRes = await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual" });
      assert.equal(rootRes.status, 302);
      assert.equal(rootRes.headers.get("location"), "/dashboard");

      const dashRes = await fetch(`http://127.0.0.1:${port}/dashboard`);
      assert.equal(dashRes.status, 200);
      const html = await dashRes.text();
      assert.ok(html.includes("weareTik Control Dashboard"));
      assert.equal(/https?:\/\//i.test(html), false);

      const cssRes = await fetch(`http://127.0.0.1:${port}/dashboard/dashboard.css`);
      assert.equal(cssRes.status, 200);

      const jsRes = await fetch(`http://127.0.0.1:${port}/dashboard/dashboard.js`);
      assert.equal(jsRes.status, 200);
      const jsText = await jsRes.text();
      assert.equal(/https?:\/\//i.test(jsText), false);

      const travRes = await fetch(`http://127.0.0.1:${port}/dashboard/%2e%2e/package.json`);
      assert.ok(travRes.status === 403 || travRes.status === 404);

      const statusRes = await fetch(`http://127.0.0.1:${port}/api/config/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        host: string;
        features: Record<string, boolean>;
        tikfinityCompat: { enabled: boolean; port: number };
      };
      assert.equal(statusJson.host, "127.0.0.1");
      assert.equal(statusJson.features.tikfinityCompatEnabled, false);
      assert.equal(statusJson.tikfinityCompat.port, 21213);
    } finally {
      await daemon.stop();
    }
  });
});
