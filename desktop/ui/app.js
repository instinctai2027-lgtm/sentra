// The window is a view over the local service. Everything on screen comes from
// 127.0.0.1:8766: sessions, the curriculum on this laptop, performance, and Senna.
// No website is involved, and nothing here decides anything on its own.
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
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));

// ------------------------------------------------------------------ tabs
let activeTab = "session";
document.querySelectorAll(".tab").forEach((button) => {
  button.addEventListener("click", () => {
    activeTab = button.dataset.tab;
    document.querySelectorAll(".tab").forEach((other) => other.classList.toggle("active", other === button));
    document.querySelectorAll(".panel").forEach((panel) => panel.classList.toggle("active", panel.id === `panel-${activeTab}`));
    void refreshTab();
  });
});

function setState(text, tone) {
  const node = el("agent-state");
  node.textContent = text;
  node.className = `pill ${tone || ""}`;
}

// ------------------------------------------------------------------ session
function renderSession(session) {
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
  window.__TAURI__?.core
    ?.invoke("set_tray_status", {
      text: running ? `Sentra · باقي ${Math.ceil(remaining / 60)} دقيقة` : "Sentra · مفيش جلسة",
    })
    .catch(() => {});
}

async function refreshSession() {
  try {
    const session = await call("/session");
    renderSession(session);
    const { events } = await call("/events");
    el("events").innerHTML = events
      .slice(0, 12)
      .map((event) => `<li>${esc(event.ts.replace("T", " ").slice(0, 16))} · ${esc(event.message)}</li>`)
      .join("");
  } catch (error) {
    setState("الخدمة مش شغالة", "off");
    el("detail").textContent = String(error.message || error);
  }
}

// ------------------------------------------------------------------ curriculum
async function refreshCurriculum() {
  try {
    const data = await call("/curriculum");
    el("curriculum-counts").textContent = `${data.counts.units} وحدة · ${data.counts.documents} كتاب`;
    if (!data.units.length) {
      el("curriculum-list").innerHTML = `<p class="muted">لسه مفيش منهج مستورد على اللابتوب.</p>`;
      return;
    }
    const byDocument = new Map();
    for (const unit of data.units) {
      const key = `${unit.subject} · ${unit.document_id}`;
      if (!byDocument.has(key)) byDocument.set(key, []);
      byDocument.get(key).push(unit);
    }
    el("curriculum-list").innerHTML = [...byDocument.entries()]
      .map(([key, units]) => {
        const title = key.split(" · ")[0];
        const rows = units
          .map(
            (unit) =>
              `<li><span>${esc(unit.title)}</span><span class="muted">${unit.page_start ?? "?"}–${unit.page_end ?? "?"}</span></li>`,
          )
          .join("");
        return `<details><summary>${esc(title)} <span class="muted">(${units.length} وحدة)</span></summary><ul class="events">${rows}</ul></details>`;
      })
      .join("");
  } catch (error) {
    el("curriculum-list").innerHTML = `<p class="error">${esc(error.message)}</p>`;
  }
}

// ------------------------------------------------------------------ performance
async function refreshPerformance() {
  try {
    const snapshot = await call("/performance");
    const latest = snapshot.latest || {};
    el("perf-backend").textContent = snapshot.backend === "unavailable" ? "مش متاح على النظام ده" : snapshot.backend;
    el("perf-cpu").textContent = `${latest.cpuPercent ?? 0}%`;
    el("perf-mem").textContent = `${latest.memoryPercent ?? 0}% (${latest.memoryUsedMb ?? 0} MB)`;
    el("perf-disk").textContent = `${latest.diskPercent ?? 0}%`;
    const own = latest.own || {};
    el("perf-own").textContent = Object.entries(own)
      .map(([piece, totals]) => `${piece}: ${totals.cpu ?? 0}% · ${totals.memoryMb ?? 0} MB`)
      .join("  |  ");
    el("perf-processes").innerHTML = (latest.processes || [])
      .map((process) => `<li>${esc(process.name)} · ${process.cpu_percent}% · ${process.memory_mb} MB</li>`)
      .join("");
  } catch (error) {
    el("perf-backend").textContent = String(error.message || error);
  }
}

// ------------------------------------------------------------------ senna
async function refreshSenna() {
  try {
    const state = await call("/senna");
    const tutor = state.tutor || {};
    const ready = Boolean(tutor.ok && tutor.modelAvailable);
    el("senna-state").textContent = state.examActive ? "مقفول: امتحان شغال" : ready ? "جاهز" : "الموديل مش شغال";
    el("senna-state").className = `pill ${state.examActive ? "off" : ready ? "on" : "off"}`;
    el("senna-model").textContent = `الموديل: ${tutor.model || "—"} · ${tutor.chunks ?? 0} مقطع من المنهج`;
    el("senna-help").textContent = ready
      ? "بيجاوب من منهجك، وبيذكر الدرس والصفحة."
      : "عشان تشغّله: نزّل Ollama، وبعدها ollama pull qwen2.5:7b-instruct-q4_K_M، وبعدها شغّل study-lockdown tutor. لحد ما ده يحصل، سينا مش هتجاوب على أي حاجة.";
  } catch (error) {
    el("senna-state").textContent = String(error.message || error);
  }
}

el("senna-ask").addEventListener("click", async () => {
  const question = el("senna-question").value.trim();
  if (!question) return;
  el("senna-error").hidden = true;
  el("senna-ask").disabled = true;
  try {
    const result = await call("/senna/ask", { method: "POST", body: JSON.stringify({ question }) });
    if (result.answer) {
      const citations = (result.citations || []).map((c) => `${c.title} · ص ${c.page}`).join(" · ");
      el("senna-answers").insertAdjacentHTML(
        "afterbegin",
        `<li class="card"><p class="muted">${esc(question)}</p><p>${esc(result.answer)}</p><p class="muted">${esc(citations)}</p></li>`,
      );
      el("senna-question").value = "";
    } else if (result.error === "exam_in_progress") {
      el("senna-error").textContent = "سينا مش بتجاوب أثناء الامتحان. اسأل بعد ما يخلص.";
      el("senna-error").hidden = false;
    } else {
      el("senna-error").textContent = String(result.message || result.error || "مردتش");
      el("senna-error").hidden = false;
    }
  } catch (error) {
    el("senna-error").textContent = String(error.message || error);
    el("senna-error").hidden = false;
  } finally {
    el("senna-ask").disabled = false;
  }
});

// ------------------------------------------------------------------ actions
el("start").addEventListener("click", async () => {
  el("start-error").hidden = true;
  try {
    await call("/session/start", {
      method: "POST",
      body: JSON.stringify({
        category: el("category").value,
        minutes: Number(el("minutes").value) || 60,
      }),
    });
    await refreshSession();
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
    await refreshSession();
  } catch (error) {
    el("stop-error").textContent = String(error.message || error);
    el("stop-error").hidden = false;
  }
});

el("emergency").addEventListener("click", async () => {
  el("stop-error").hidden = true;
  try {
    await call("/session/emergency", { method: "POST", body: JSON.stringify({ reason: "manual" }) });
    await refreshSession();
  } catch (error) {
    el("stop-error").textContent = String(error.message || error);
    el("stop-error").hidden = false;
  }
});

async function refreshTab() {
  if (activeTab === "session") return refreshSession();
  if (activeTab === "curriculum") return refreshCurriculum();
  if (activeTab === "performance") return refreshPerformance();
  if (activeTab === "senna") return refreshSenna();
  return undefined;
}

(async function boot() {
  try {
    token = (await window.__TAURI__.core.invoke("local_token")) || "";
  } catch {
    // Opened as a plain file for a design check: no token, no control.
    token = "";
  }
  await refreshSession();
  setInterval(() => {
    void refreshTab();
  }, 5000);
})();
