(function () {
  const $ = (id) => document.getElementById(id);

  const tabs = document.querySelectorAll(".tab");
  const panels = document.querySelectorAll(".panel");
  tabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      tabs.forEach((b) => b.classList.remove("active"));
      panels.forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      const target = $(`tab-${btn.dataset.tab}`);
      if (target) target.classList.add("active");
    });
  });

  async function api(path, options) {
    const res = await fetch(path, options);
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  function appendFeed(label, detail) {
    const feed = $("eventFeed");
    const li = document.createElement("li");
    const left = document.createElement("span");
    left.textContent = `[${new Date().toLocaleTimeString()}] ${label}: ${detail}`;
    li.append(left);
    feed.prepend(li);
    while (feed.children.length > 50) {
      feed.lastElementChild.remove();
    }
  }

  function updateTotals(totals) {
    if (!totals) return;
    $("mEvents").textContent = String(totals.events ?? 0);
    $("mLikes").textContent = String(totals.likes ?? 0);
    $("mFollows").textContent = String(totals.follows ?? 0);
    $("mDiamonds").textContent = String(totals.diamonds ?? 0);
  }

  function setConnState(state) {
    const dot = $("connDot");
    const label = $("connLabel");
    label.textContent = `Room: ${state}`;
    dot.className = "dot";
    if (state === "connected") dot.classList.add("connected");
    if (state === "error") dot.classList.add("error");
  }

  async function refreshHealth() {
    const res = await api("/health");
    if (res.ok) {
      setConnState(res.data.connectionState || "idle");
      $("wsClientsLabel").textContent = `WS: ${res.data.wsClients ?? 0}`;
    }
  }

  async function refreshPresets() {
    const res = await api("/api/presets");
    const list = $("presetList");
    list.textContent = "";
    if (!res.ok) {
      $("presetStatus").textContent = res.data.error || `Status ${res.status}`;
      return;
    }
    $("presetStatus").textContent = `Active: ${res.data.activePreset}`;
    for (const name of res.data.presets || []) {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.textContent = name === res.data.activePreset ? `${name} (active)` : name;
      const btn = document.createElement("button");
      btn.className = "btn small";
      btn.textContent = "Activate";
      btn.addEventListener("click", async () => {
        const act = await api("/api/presets/activate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        $("presetStatus").textContent = act.ok
          ? `Switched to ${act.data.activePreset}`
          : `Failed: ${(act.data.errors || []).join(", ")}`;
        void refreshPresets();
      });
      li.append(span, btn);
      list.append(li);
    }
  }

  async function refreshQueue() {
    const res = await api("/api/queue");
    $("queueStats").textContent = JSON.stringify(res.data, null, 2);
  }

  async function refreshPoints() {
    const res = await api("/api/points?limit=20");
    const list = $("pointsList");
    list.textContent = "";
    const viewers = res.data.viewers || [];
    if (viewers.length === 0) {
      const li = document.createElement("li");
      li.textContent = "No viewer points yet.";
      list.append(li);
      return;
    }
    for (const v of viewers) {
      const li = document.createElement("li");
      const left = document.createElement("span");
      left.textContent = `${v.nickname || v.uniqueId} (@${v.uniqueId})`;
      const right = document.createElement("strong");
      right.textContent = `${v.points} pts · Lvl ${v.level}`;
      li.append(left, right);
      list.append(li);
    }
  }

  async function refreshSongs() {
    const res = await api("/api/songs");
    const list = $("songsList");
    list.textContent = "";
    const songs = res.data.songs || [];
    if (songs.length === 0) {
      const li = document.createElement("li");
      li.textContent = "Song queue is empty.";
      list.append(li);
      return;
    }
    for (const s of songs) {
      const li = document.createElement("li");
      const left = document.createElement("span");
      left.textContent = `${s.title} (${s.status || "pending"})`;
      const btn = document.createElement("button");
      btn.className = "btn small";
      btn.textContent = "Skip";
      btn.addEventListener("click", async () => {
        await api(`/api/songs/${encodeURIComponent(s.id)}/skip`, { method: "POST" });
        void refreshSongs();
      });
      li.append(left, btn);
      list.append(li);
    }
  }

  async function refreshConfig() {
    const res = await api("/api/config/status");
    const list = $("flagsList");
    list.textContent = "";
    if (!res.ok) return;

    const features = res.data.features || {};
    for (const [key, val] of Object.entries(features)) {
      const li = document.createElement("li");
      const left = document.createElement("span");
      left.textContent = key;
      const right = document.createElement("span");
      right.textContent = val ? "ENABLED" : "DISABLED";
      right.className = val ? "tag-on" : "tag-off";
      li.append(left, right);
      list.append(li);
    }

    const compat = res.data.tikfinityCompat || {};
    const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
    $("compatUrl").value = `${wsProto}//${compat.host || "127.0.0.1"}:${compat.port || 21213}/`;
    $("compatStatus").textContent = compat.enabled
      ? `Enabled · Connected game clients: ${compat.clients ?? 0}`
      : "Disabled by default (set features.tikfinity_compat = true in config/rules.toml)";
  }

  function renderOverlayUrls() {
    const hide = $("chkHideStatus").checked ? "?hideStatus=1" : "";
    const base = `${location.protocol}//${location.host}/overlays/`;
    const names = [
      "alerts.html",
      "goals.html",
      "counters.html",
      "widgets.html",
      "last-events.html",
      "subathon-timer.html",
    ];
    const list = $("overlayList");
    list.textContent = "";
    for (const name of names) {
      const url = `${base}${name}${hide}`;
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.textContent = url;
      const btn = document.createElement("button");
      btn.className = "btn small";
      btn.textContent = "Copy";
      btn.addEventListener("click", () => {
        navigator.clipboard?.writeText(url);
        btn.textContent = "Copied";
        setTimeout(() => { btn.textContent = "Copy"; }, 1200);
      });
      li.append(span, btn);
      list.append(li);
    }
  }

  $("btnConnect").addEventListener("click", async () => {
    const username = $("usernameInput").value.trim();
    const res = await api("/api/connector/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username || undefined }),
    });
    $("connectorMsg").textContent = res.ok
      ? `Started (${res.data.username || "active adapter"}): ${res.data.status}`
      : `Error: ${res.data.error || res.data.reason || res.status}`;
    void refreshHealth();
  });

  $("btnDisconnect").addEventListener("click", async () => {
    const res = await api("/api/connector/stop", { method: "POST" });
    $("connectorMsg").textContent = res.ok ? `Stopped (${res.data.status})` : `Error ${res.status}`;
    void refreshHealth();
  });

  document.querySelectorAll("[data-sim]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const kind = btn.dataset.sim;
      const payloads = {
        chat: { type: "chat", user: { userId: "sim1", uniqueId: "tester", nickname: "Tester" }, payload: { comment: "Hello from dashboard!" } },
        gift: { type: "gift", user: { userId: "sim1", uniqueId: "tester", nickname: "Tester" }, payload: { giftId: "5655", giftName: "Rose", diamondCount: 1, repeatCount: 5, repeatEnd: true } },
        like: { type: "like", user: { userId: "sim1", uniqueId: "tester", nickname: "Tester" }, payload: { likeCount: 15 } },
        follow: { type: "follow", user: { userId: "sim1", uniqueId: "tester", nickname: "Tester" }, payload: {} },
      };
      const res = await api("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloads[kind]),
      });
      $("simStatus").textContent = res.ok ? `Accepted (${res.data.eventId})` : `Failed (${res.status})`;
    });
  });

  $("btnClearFeed").addEventListener("click", () => { $("eventFeed").textContent = ""; });
  $("btnRefreshPresets").addEventListener("click", () => void refreshPresets());
  $("btnRefreshQueue").addEventListener("click", () => void refreshQueue());
  $("btnQueuePause").addEventListener("click", async () => { await api("/api/queue/pause", { method: "POST" }); void refreshQueue(); });
  $("btnQueueResume").addEventListener("click", async () => { await api("/api/queue/resume", { method: "POST" }); void refreshQueue(); });
  $("btnQueueClear").addEventListener("click", async () => { await api("/api/queue/clear", { method: "POST" }); void refreshQueue(); });
  $("chkHideStatus").addEventListener("change", renderOverlayUrls);
  $("btnCopyCompat").addEventListener("click", () => { navigator.clipboard?.writeText($("compatUrl").value); });
  $("btnRefreshPoints").addEventListener("click", () => void refreshPoints());
  $("btnRefreshSongs").addEventListener("click", () => void refreshSongs());
  $("btnClearSongs").addEventListener("click", async () => { await api("/api/songs", { method: "DELETE" }); void refreshSongs(); });
  $("btnRefreshConfig").addEventListener("click", () => void refreshConfig());

  function connectWs() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.addEventListener("message", (msg) => {
      try {
        const env = JSON.parse(msg.data);
        if (env.type === "snapshot" && env.data) {
          setConnState(env.data.connectionState || "idle");
          updateTotals(env.data.totals);
        } else if (env.type === "room_status" && env.data) {
          setConnState(env.data.state || "idle");
          appendFeed("room_status", `${env.data.state}${env.data.message ? " — " + env.data.message : ""}`);
        } else if (env.type === "event" && env.data) {
          const e = env.data;
          const user = e.user ? (e.user.nickname || e.user.uniqueId) : "System";
          appendFeed(e.type, `${user} ${JSON.stringify(e.payload || {})}`);
          void refreshHealth();
        }
      } catch {
        // Ignore malformed frames
      }
    });
    ws.addEventListener("close", () => setTimeout(connectWs, 2000));
  }

  renderOverlayUrls();
  connectWs();
  void refreshHealth();
  void refreshPresets();
  void refreshQueue();
  void refreshPoints();
  void refreshSongs();
  void refreshConfig();
})();
