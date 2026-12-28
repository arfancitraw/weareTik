import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { LocalHttpServer } from "../src/server/http-server.js";

describe("Additional Overlays & Local Audio Asset Picker (Issue #15)", () => {
  it("serves last-events.html and subathon-timer.html with zero external URLs", async () => {
    const port = 4098;
    const server = new LocalHttpServer({
      host: "127.0.0.1",
      port,
      sessionId: "sess-15",
      sourceMode: "replay",
      publicDir: path.resolve("public"),
      startedAtMs: Date.now(),
      getConnectionState: () => "connected",
      getWsClientCount: () => 0,
      onSimulateEvent: () => {},
    });
    await server.listen();

    try {
      for (const file of ["last-events.html", "subathon-timer.html"]) {
        const res = await fetch(`http://127.0.0.1:${port}/overlays/${file}`);
        assert.equal(res.status, 200);
        const html = await res.text();
        assert.equal(/https?:\/\//i.test(html), false, `${file} must have zero external URLs`);
        assert.ok(html.includes("hideStatus"));
      }
    } finally {
      await server.close();
    }
  });

  it("lists only .mp3 and .wav files from GET /api/assets", async () => {
    const tmpPublic = fs.mkdtempSync(path.join(os.tmpdir(), "wearetik-assets-"));
    const assetsDir = path.join(tmpPublic, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, "alert.wav"), Buffer.alloc(4));
    fs.writeFileSync(path.join(assetsDir, "fanfare.mp3"), Buffer.alloc(4));
    fs.writeFileSync(path.join(assetsDir, "secret.env"), "TOKEN=abc");
    fs.writeFileSync(path.join(assetsDir, "notes.txt"), "ignore me");

    const port = 4099;
    const server = new LocalHttpServer({
      host: "127.0.0.1",
      port,
      sessionId: "sess-15b",
      sourceMode: "replay",
      publicDir: tmpPublic,
      startedAtMs: Date.now(),
      getConnectionState: () => "connected",
      getWsClientCount: () => 0,
      onSimulateEvent: () => {},
    });
    await server.listen();

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/assets`);
      assert.equal(res.status, 200);
      const json = (await res.json()) as { assets: string[] };
      assert.deepEqual(json.assets, ["alert.wav", "fanfare.mp3"]);
    } finally {
      await server.close();
      fs.rmSync(tmpPublic, { recursive: true, force: true });
    }
  });
});
