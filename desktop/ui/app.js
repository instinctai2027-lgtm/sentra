// The window is a view over the local service. It holds no session logic of its own:
// every action goes to 127.0.0.1:8766 with the install token the shell generated.
const BASE = "http://127.0.0.1:8766";
let token = "";

async function call(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      "x-sentra-local-token": token,
      ...(options.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

const el = (id) => document.getElementById(id);

function setState(text, tone) {
  const node = el("agent-state");
  node.textContent = text;
  node.className = `pill ${tone || ""}`;
}

function render(session) {
  const running = Boolean(session.enforcing);
  el("start-card").hidden = running;
  el("stop-card").hidden = !running;
  el("headline").textContent = running ? "جلسة شغالة" : "مفيش جلسة شغالة";
  el("detail").textContent = running
    ? `${session.category || ""} · ${session.mode || ""}`
    : "ابدأ جلسة والمتصفح والأجهزة هتتقفل على المسموح بس.";
  const remaining = Number(session.remainingSeconds);
  el("remaining").textContent =
    running && Number.isFinite(remaining) && remaining > 0
      ? `${Math.floor(remaining / 60)}:${String(Math.max(0, remaining % 60)).padStart(2, "0")}`
      : "—";
  setState(running ? "الفرض شغال" : "مستني", running ? "on" : "off");
  // The tray tooltip is the reminder when the window is behind something.
  window.__TAURI__?.core
    ?.invoke("set_tray_status", {
      text: running ? `Sentra · باقي ${Math.ceil(remaining / 60)} دقيقة` : "Sentra · مفيش جلسة",
    })
    .catch(() => {});
}

async function refresh() {
  try {
    const session = await call("/session");
    render(session);
    const { events } = await call("/events");
    el("events").innerHTML = events
      .slice(0, 12)
      .map((event) => `<li>${event.ts.replace("T", " ").slice(0, 16)} · ${event.message}</li>`)
      .join("");
  } catch (error) {
    setState("الخدمة مش شغالة", "off");
    el("detail").textContent = String(error.message || error);
  }
}

el("start").addEventListener("click", async () => {
  el("start-error").hidden = true;
  try {
    await call("/session/start", {
      method: "POST",
      body: JSON.stringify({
        category: el("category").value.trim() || "custom",
        minutes: Number(el("minutes").value) || 60,
      }),
    });
    await refresh();
  } catch (error) {
    el("start-error").textContent = String(error.message || error);
    el("start-error").hidden = false;
  }
});

el("stop").addEventListener("click", async () => {
  el("stop-error").hidden = true;
  try {
    await call("/session/stop", {
      method: "POST",
      body: JSON.stringify({ passphrase: el("passphrase").value }),
    });
    await refresh();
  } catch (error) {
    el("stop-error").textContent = String(error.message || error);
    el("stop-error").hidden = false;
  }
});

el("emergency").addEventListener("click", async () => {
  el("stop-error").hidden = true;
  try {
    await call("/session/emergency", { method: "POST", body: JSON.stringify({ reason: "manual" }) });
    await refresh();
  } catch (error) {
    el("stop-error").textContent = String(error.message || error);
    el("stop-error").hidden = false;
  }
});

(async function boot() {
  try {
    token = (await window.__TAURI__.core.invoke("local_token")) || "";
  } catch {
    // Running the UI in a plain browser (design check only): no token, no control.
    token = "";
  }
  await refresh();
  setInterval(refresh, 5000);
})();
