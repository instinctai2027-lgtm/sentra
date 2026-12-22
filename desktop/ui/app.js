// The window is a view over the local service. Everything on screen comes from
// 127.0.0.1:8766: sessions, the curriculum on this laptop, performance, and Senna.
// No website is involved, and nothing here decides anything on its own.
const BASE = "http://127.0.0.1:8766";
let token = "";

async function call(path, options = {}) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      ...options,
      headers: {
        "content-type": "application/json",
        "x-sentra-local-token": token,
        ...(options.headers || {}),
      },
    });
  } catch (error) {
    // The service is not reachable at all: that is a different failure from the
    // service answering with an error, and the screen says which one it is.
    backendDown = true;
    throw new Error(`الخدمة المحلية مش بترد على ${BASE}`);
  }
  backendDown = false;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // A session that cannot enforce says so with a code the screen can act on.
    const error = new Error(body.error || `HTTP ${response.status}`);
    error.code = body.code || "";
    throw error;
  }
  return body;
}

const el = (id) => document.getElementById(id);

// One empty state, used everywhere a list can be empty: icon, sentence, and what to do.
function emptyState(icon, title, hint) {
  return `<div class="empty-state"><span class="icon">${icon}</span><strong>${esc(title)}</strong><span>${esc(hint)}</span></div>`;
}

// A tab that polls every few seconds must not rebuild identical markup: that is what
// makes a window flicker. Each renderer keeps its last payload signature.
const signatures = new Map();
function changed(key, value) {
  const signature = JSON.stringify(value);
  if (signatures.get(key) === signature) return false;
  signatures.set(key, signature);
  return true;
}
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

// The pill's tones are named after how they read, not after the state they show.
const PILL_TONES = { on: "good", off: "", warn: "warn", danger: "danger" };

// Who holds 127.0.0.1:8766, in the words a student can act on.
const PORT_OWNERS = {
  ours: "البرنامج شغّلها بنفسه",
  adopted: "خدمة كانت شغالة قبل ما البرنامج يفتح",
  stale: "نسخة قديمة من Sentra ماسكة المنفذ",
  foreign: "برنامج تاني واخد المنفذ",
  none: "مفيش حاجة بترد",
};

function setState(text, tone) {
  const node = el("agent-state");
  node.textContent = text;
  node.className = `pill ${PILL_TONES[tone] ?? (tone || "")}`;
}

// ------------------------------------------------------------------ session
function renderSession(session) {
  const running = Boolean(session.enforcing);
  el("start-card").hidden = running;
  el("stop-card").hidden = !running;
  el("headline").textContent = running ? "جلسة شغالة" : "مفيش جلسة شغالة";
  el("detail").textContent = running
    ? `${subjectLabel(session.category)} · ${MODE_LABELS[session.mode] || "جلسة"}`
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
    const recent = events.slice(0, 12);
    if (changed("events", recent)) {
      el("events").innerHTML = recent.length
        ? recent
            .map((event) => `<li><span>${esc(event.message)}</span><span class="muted mono" dir="ltr">${esc(event.ts.replace("T", " ").slice(11, 16))}</span></li>`)
            .join("")
        : emptyState("🕒", "مفيش أحداث لسه", "أول ما تبدأ جلسة هتلاقي كل حاجة بتحصل هنا.");
    }
    await showServiceNote();
  } catch (error) {
    // The headline keeps describing the session; the failure gets its own line and the
    // events list says it could not load, instead of silently staying blank.
    setState("الخدمة مش شغالة", "danger");
    el("events").innerHTML = emptyState("⚠️", "مش قادر أقرأ الأحداث", String(error.message || error));
  }
}

// A window that found a service already running says so once, quietly: it explains why
// the pid on the diagnostic card belongs to a process this window did not start.
async function showServiceNote() {
  const note = el("service-note");
  try {
    const details = (await invokeShell("diagnostics")) || {};
    if (details.port_owner === "adopted") {
      note.textContent = "الخدمة كانت شغالة قبل ما البرنامج يفتح، والبرنامج بيكمّل عليها.";
      note.hidden = false;
      return;
    }
  } catch {
    // Opened outside the shell for a design check: nothing to say.
  }
  note.hidden = true;
}

// ------------------------------------------------------------------ curriculum
async function refreshCurriculum() {
  try {
    const data = await call("/curriculum");
    el("curriculum-counts").textContent = `${data.counts.units} وحدة · ${data.counts.documents} كتاب`;
    if (!data.units.length) {
      el("curriculum-list").innerHTML = emptyState("📚", "لسه مفيش منهج على اللابتوب", "المنهج بيتحمّل مع التثبيت، ولو مش موجود استورد الكتب.");
      return;
    }
    const byDocument = new Map();
    for (const unit of data.units) {
      const key = `${unit.subject} · ${unit.document_id}`;
      if (!byDocument.has(key)) byDocument.set(key, []);
      byDocument.get(key).push(unit);
    }
    if (!changed("curriculum", data.counts)) return;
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
    el("perf-backend").textContent = METRIC_BACKENDS[snapshot.backend] || "قياس أساسي";
    el("perf-cpu").textContent = `${latest.cpuPercent ?? 0}%`;
    el("perf-mem").textContent = `${latest.memoryPercent ?? 0}% · ${arabicMb(latest.memoryUsedMb ?? 0)}`;
    el("perf-disk").textContent = `${latest.diskPercent ?? 0}%`;
    const own = latest.own || {};
    el("perf-own").textContent = Object.entries(own)
      .map(([piece, totals]) => `${SERVICE_NAMES[piece] || piece}: ${totals.cpu ?? 0}% · ${arabicMb(totals.memoryMb ?? 0)}`)
      .join("   ·   ");
    if (changed("perf", latest)) {
      const processes = latest.processes || [];
      el("perf-processes").innerHTML = processes.length
        ? processes
            .map((process) => `<li><span>${esc(process.name)}</span><span class="muted mono" dir="ltr">${process.cpu_percent}% · ${process.memory_mb} MB</span></li>`)
            .join("")
        : emptyState("📈", "مفيش عمليات بتاكل موارد", "الجهاز هادي دلوقتي.");
    }
  } catch (error) {
    el("perf-backend").textContent = String(error.message || error);
  }
}

// ------------------------------------------------------------------ senna
async function refreshSenna() {
  try {
    const state = await call("/senna");
    const tutor = state.tutor || {};
    const hostedMode = Boolean(aiConfig && aiConfig.mode === "hosted" && aiConfig.ready);
    const ready = Boolean(tutor.ok && tutor.modelAvailable) || hostedMode;
    el("senna-state").textContent = state.examActive ? "مقفول: امتحان شغال" : ready ? "جاهز" : "الموديل مش شغال";
    el("senna-state").className = `pill ${state.examActive ? "off" : ready ? "on" : "off"}`;
    // In hosted mode the model that answers is his provider's, not the local one.
    const hosted = aiConfig && aiConfig.mode === "hosted";
    const model = hosted ? aiConfig.model || "—" : tutor.model || "—";
    el("senna-model").textContent = `الموديل: ${model} · ${tutor.chunks ?? 0} مقطع من المنهج`;
    el("senna-help").textContent = hosted
      ? "بيجاوب من منهجك بمفتاحك، وبيذكر الدرس والصفحة."
      : ready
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
    el("start-error").textContent =
      error.code === "needs_admin"
        ? `${error.message} اقفل البرنامج وافتحه بـ Run as administrator.`
        : String(error.message || error);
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

// ------------------------------------------------------------------ exams
let examState = null;      // last /exams payload
let examAttemptId = null;  // the paper on screen, so a 5s refresh never wipes answers
let examEndsAt = null;

// The engine's mode names never reach the screen: a student reads Arabic, not enums.
const MODE_LABELS = {
  NORMAL_MODE: "وضع عادي",
  STUDY_MODE: "مذاكرة",
  EXAM_MODE: "وضع الامتحان",
  SCHEDULED_EXIT: "خروج مجدول",
  ACHIEVEMENT_EXIT: "خروج بالمهمة",
  EMERGENCY_RECOVERY: "خروج طارئ",
};

const SUBJECT_LABELS = {
  arabic: "عربي",
  english: "إنجليزي",
  history: "تاريخ",
  programming: "برمجة وذكاء اصطناعي",
  german: "ألماني (كورس)",
  cisco: "Cisco (كورس)",
};
const subjectLabel = (subject) => SUBJECT_LABELS[subject] || subject;

const SESSION_STATUS = { completed: "خلصت", aborted: "اتلغت", active: "شغالة", exam: "امتحان", stopping: "بتقفل" };
const sessionStatus = (status) => SESSION_STATUS[status] || status;

function examBankLine(bank) {
  const rows = (bank && bank.subjects) || [];
  if (!rows.length) return "بنك الأسئلة فاضي — أضف سؤال من تحت";
  return rows
    .map((row) => `${subjectLabel(row.subject)}: ${row.items} سؤال (رسمي ${row.official || 0}، مكتوب ${row.manual || 0})`)
    .join(" · ");
}

function renderExamPaper(paper) {
  el("exam-paper").hidden = false;
  el("exam-result").hidden = true;
  el("exam-title").textContent = `امتحان ${subjectLabel(paper.subject)} — ${paper.total} سؤال`;
  el("exam-lock").textContent = "الإنترنت مقفول أثناء الامتحان، وسينا مش هتجاوب. الورقة بتتسلّم مرة واحدة.";
  const host = el("exam-items");
  host.innerHTML = "";
  paper.items.forEach((item, index) => {
    const card = document.createElement("div");
    card.className = "exam-item";
    const head = document.createElement("p");
    // dir="auto" lets an English question read left to right inside the Arabic window.
    head.dir = "auto";
    head.innerHTML = `<strong>${index + 1}.</strong> ${esc(item.prompt)}` +
      (item.page ? ` <span class="muted">(صفحة ${esc(item.page)})</span>` : "");
    card.appendChild(head);
    if (item.kind === "mcq") {
      item.choices.forEach((choice, choiceIndex) => {
        const label = document.createElement("label");
        label.className = "choice";
        label.innerHTML = `<input type="radio" name="item-${item.id}" value="${choiceIndex}" /> <span dir="auto">${esc(choice)}</span>`;
        card.appendChild(label);
      });
    } else {
      const area = document.createElement("textarea");
      area.rows = 3;
      area.dataset.item = item.id;
      area.placeholder = "اكتب إجابتك";
      card.appendChild(area);
    }
    host.appendChild(card);
  });
  examAttemptId = paper.attemptId;
  examEndsAt = paper.plannedMinutes ? Date.now() + paper.plannedMinutes * 60000 : null;
}

function collectAnswers() {
  const answers = [];
  document.querySelectorAll("#exam-items .exam-item").forEach((card) => {
    const radio = card.querySelector("input[type=radio]:checked");
    const area = card.querySelector("textarea[data-item]");
    if (radio) answers.push({ itemId: radio.name.replace("item-", ""), choice: radio.value });
    else if (area) answers.push({ itemId: area.dataset.item, text: area.value });
  });
  return answers;
}

function renderExamResult(review) {
  el("exam-paper").hidden = true;
  el("exam-result").hidden = false;
  examAttemptId = null;
  examEndsAt = null;
  el("exam-score").textContent = `${review.autoScore} من ${review.total} اتصححوا لوحدهم` +
    (review.selfMarked ? ` · ${review.selfMarked} اتقيّموا بإيدك` : "");
  el("exam-result-note").textContent = review.pendingMarking
    ? `${review.pendingMarking} سؤال محتاج تقييمك: الكتاب مطبعش إجابته، فافتح الصفحة وقدّر إجابتك.`
    : "كل الأسئلة اتقيّمت.";
  const host = el("exam-review");
  host.innerHTML = "";
  review.items.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "exam-item";
    const verdict = item.correct === true ? "صح" : item.correct === false ? "غلط" : "محتاج تقييم";
    row.innerHTML = `<p><strong>${index + 1}.</strong> ${esc(item.prompt)}</p>` +
      `<p class="muted" dir="auto">إجابتك: ${esc(item.given ?? "—")} · ${esc(verdict)}` +
      (item.page ? ` · صفحة ${esc(item.page)}` : "") + `</p>` +
      (item.answer ? `<p class="muted">الإجابة المسجلة: ${esc(item.answer)}</p>` : "");
    if (item.gradedBy === "pending") {
      const yes = document.createElement("button");
      yes.textContent = "صح";
      yes.className = "primary";
      const no = document.createElement("button");
      no.textContent = "غلط";
      no.className = "danger";
      const send = (correct) => async () => {
        try {
          const updated = await call("/exams/mark", {
            method: "POST",
            body: JSON.stringify({ attemptId: review.attemptId, itemId: item.itemId, correct }),
          });
          renderExamResult(updated);
        } catch (error) {
          el("exam-submit-error").textContent = String(error.message || error);
          el("exam-submit-error").hidden = false;
        }
      };
      yes.addEventListener("click", send(true));
      no.addEventListener("click", send(false));
      const buttons = document.createElement("div");
      buttons.className = "row gap";
      buttons.append(yes, no);
      row.appendChild(buttons);
    }
    host.appendChild(row);
  });
}

async function refreshExams() {
  try {
    examState = await call("/exams");
  } catch (error) {
    el("exam-bank").textContent = "بنك الأسئلة مش متاح";
    return;
  }
  el("exam-bank").textContent = examBankLine(examState.bank);
  const open = examState.open;
  if (open && open.status === "open" && examAttemptId !== open.attemptId) {
    renderExamPaper(open);
  }
  if (!open && examAttemptId === null) {
    el("exam-paper").hidden = true;
  }
  if (examEndsAt) {
    const left = Math.max(0, Math.round((examEndsAt - Date.now()) / 1000));
    el("exam-timer").textContent = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
  } else {
    el("exam-timer").textContent = "—";
  }
}

el("exam-start").addEventListener("click", async () => {
  el("exam-error").hidden = true;
  try {
    const payload = {
      subject: el("exam-subject").value,
      count: Number(el("exam-count").value || 10),
      minutes: Number(el("exam-minutes").value || 30),
    };
    const result = await call("/exams/start", { method: "POST", body: JSON.stringify(payload) });
    examAttemptId = null;
    renderExamPaper(result.attempt);
    await refreshSession();
  } catch (error) {
    el("exam-error").textContent = String(error.message || error);
    el("exam-error").hidden = false;
  }
});

el("exam-submit").addEventListener("click", async () => {
  el("exam-submit-error").hidden = true;
  if (!examAttemptId) return;
  try {
    const review = await call("/exams/submit", {
      method: "POST",
      body: JSON.stringify({ attemptId: examAttemptId, answers: collectAnswers() }),
    });
    renderExamResult(review);
    await refreshSession();
  } catch (error) {
    el("exam-submit-error").textContent = String(error.message || error);
    el("exam-submit-error").hidden = false;
  }
});

el("q-add").addEventListener("click", async () => {
  el("q-error").hidden = true;
  const kind = el("q-kind").value;
  const choices = Array.from(document.querySelectorAll(".q-choice")).map((input) => input.value.trim()).filter(Boolean);
  const answer = kind === "mcq" ? String(Math.max(1, Number(el("q-answer").value || 1)) - 1) : el("q-open-answer").value;
  try {
    await call("/questions", {
      method: "POST",
      body: JSON.stringify({
        subject: el("q-subject").value,
        prompt: el("q-prompt").value,
        kind,
        choices: kind === "mcq" ? choices : [],
        answer,
      }),
    });
    el("q-prompt").value = "";
    el("q-open-answer").value = "";
    document.querySelectorAll(".q-choice").forEach((input) => { input.value = ""; });
    await refreshExams();
  } catch (error) {
    el("q-error").textContent = String(error.message || error);
    el("q-error").hidden = false;
  }
});

// ------------------------------------------------------------------ report
// One date shape everywhere: a student should never have to decode 2026/12/21، 8:10:00 م.
function formatWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("ar-EG-u-nu-latn", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
}

function minutes(seconds) {
  return Math.round(Number(seconds || 0) / 60);
}

async function refreshReport() {
  let report;
  try {
    report = await call("/report");
  } catch (error) {
    el("report-note").textContent = "التقرير مش متاح دلوقتي";
    return;
  }
  el("report-minutes").textContent = `${report.studyMinutes || 0} دقيقة مذاكرة`;
  const subjects = el("report-subjects");
  subjects.innerHTML = "";
  if (!report.subjects || !report.subjects.length) {
    subjects.innerHTML = emptyState("📝", "لسه مفيش امتحانات مسلّمة", "أول امتحان تسلّمه هيظهر هنا بنتيجته.");
  } else {
    report.subjects.forEach((row) => {
      const div = document.createElement("div");
      div.className = "row";
      div.innerHTML = `<span>${esc(subjectLabel(row.subject))}</span>` +
        `<span class="mono">${row.scorePercent}% · ${row.attempts} محاولة · ${row.auto} صح لوحده</span>`;
      subjects.appendChild(div);
    });
  }
  if (!changed("report", [report.subjects, report.attempts, report.sessions, report.studyMinutes])) return;
  const attempts = el("report-attempts");
  attempts.innerHTML = "";
  (report.attempts || []).forEach((attempt) => {
    const li = document.createElement("li");
    const score = attempt.status === "submitted" ? `${attempt.auto_score + attempt.self_score}/${attempt.total}` : sessionStatus(attempt.status);
    li.textContent = `${subjectLabel(attempt.subject)} · ${score} · ${formatWhen(attempt.started_at)}`;
    attempts.appendChild(li);
  });
  if (!(report.attempts || []).length) {
    attempts.innerHTML = `<li>${emptyState("✍️", "مفيش محاولات لسه", "ابدأ امتحان من تبويب الامتحانات.")}</li>`;
  }
  const sessions = el("report-sessions");
  sessions.innerHTML = "";
  if (!(report.sessions || []).length) {
    sessions.innerHTML = `<li>${emptyState("⏱️", "مفيش جلسات مسجّلة", "أول جلسة مذاكرة هتظهر هنا.")}</li>`;
  }
  (report.sessions || []).forEach((session) => {
    const li = document.createElement("li");
    li.textContent = `${subjectLabel(session.category)} · ${minutes(session.enforced_seconds)} دقيقة · ${sessionStatus(session.status)} · ${formatWhen(session.started_at)}`;
    sessions.appendChild(li);
  });
}

// ------------------------------------------------------------------ profile
// The account lives on the laptop. Until it is set up, the app shows the setup card and
// nothing else; after that the app runs with no website involved at all.
let profile = null;

function showSetup(visible) {
  el("panel-setup").hidden = !visible;
  document.querySelectorAll(".tab").forEach((tab) => { tab.hidden = visible; });
  document.querySelectorAll("main > section.panel:not(#panel-setup)").forEach((panel) => {
    if (visible) panel.classList.remove("active");
  });
  el("agent-state").textContent = visible ? "لسه محتاج إعداد" : el("agent-state").textContent;
}

async function refreshProfile() {
  try {
    profile = await call("/profile");
  } catch (error) {
    showSetup(false);
    return;
  }
  if (!profile.setupComplete) {
    showSetup(true);
    return;
  }
  showSetup(false);
  el("agent-state").textContent = `أهلاً ${profile.name}`;
}

el("setup-save").addEventListener("click", async () => {
  el("setup-error").hidden = true;
  const subjects = Array.from(document.querySelectorAll(".setup-subject:checked")).map((box) => box.value);
  const tracks = Array.from(document.querySelectorAll(".setup-track:checked")).map((box) => box.value);
  const payload = {
    name: el("setup-name").value,
    subjects,
    tracks,
    dailyGoalMinutes: Number(el("setup-goal").value || 120),
  };
  try {
    await call("/profile", { method: "POST", body: JSON.stringify(payload) });
    const code = el("setup-code").value.trim();
    if (code) await call("/activation", { method: "POST", body: JSON.stringify({ code }) });
    await refreshProfile();
    document.querySelector('[data-tab="session"]').click();
    await refreshSession();
  } catch (error) {
    el("setup-error").textContent = String(error.message || error);
    el("setup-error").hidden = false;
  }
});

// ------------------------------------------------------------------ local service
// The window is only useful when the service on 127.0.0.1:8766 answers. When it does
// not, the screen names the address it tried, whether the binary is where it should
// be, and where the log is, so a report from his laptop is diagnosable.
let backendDown = false;
let lastDiagnostics = null;

async function invokeShell(command, args = {}) {
  try {
    return await window.__TAURI__.core.invoke(command, args);
  } catch (error) {
    return { unavailable: String(error.message || error) };
  }
}

function offlineRow(label, value) {
  return `<li><span>${esc(label)}</span><span class="mono" dir="auto">${esc(value ?? "—")}</span></li>`;
}

async function showOffline(details) {
  el("panel-offline").hidden = false;
  document.querySelectorAll(".tab").forEach((tab) => { tab.hidden = true; });
  // The failure card owns the window: the setup card must not peek out underneath it.
  document.querySelectorAll("main > section.panel").forEach((panel) => {
    if (panel.id !== "panel-offline") panel.classList.remove("active");
  });
  el("panel-offline").classList.add("active");
  el("panel-setup").hidden = true;
  setState("الخدمة مش شغالة", "danger");
  const list = el("offline-details");
  list.innerHTML = "";
  list.insertAdjacentHTML("beforeend", offlineRow("العنوان", details.address || BASE));
  // "Healthy" now means our own service answered, so the label says exactly that.
  list.insertAdjacentHTML("beforeend", offlineRow("خدمتنا بترد؟", details.healthy ? "أيوه" : "لأ"));
  list.insertAdjacentHTML(
    "beforeend",
    offlineRow("مين شغال على المنفذ", PORT_OWNERS[details.port_owner] || "مش معروف"),
  );
  if (details.port_owner_pid) {
    list.insertAdjacentHTML(
      "beforeend",
      offlineRow("رقم العملية اللي ماسكة المنفذ", String(details.port_owner_pid)),
    );
  }
  if (details.port_owner_path) {
    list.insertAdjacentHTML("beforeend", offlineRow("مكان العملية دي", details.port_owner_path));
  }
  list.insertAdjacentHTML("beforeend", offlineRow("نسخة الخدمة", details.service_version || "—"));
  list.insertAdjacentHTML("beforeend", offlineRow("ملف الخدمة موجود؟", details.sidecar_exists ? "أيوه" : "لأ"));
  list.insertAdjacentHTML("beforeend", offlineRow("مكان الملف", details.sidecar_path));
  list.insertAdjacentHTML("beforeend", offlineRow("محاولات التشغيل", details.attempts));
  list.insertAdjacentHTML("beforeend", offlineRow("كود خروج العملية", details.exit_code ?? "—"));
  list.insertAdjacentHTML("beforeend", offlineRow("آخر خطأ", details.last_error));
  list.insertAdjacentHTML("beforeend", offlineRow("مجلد البيانات", details.data_dir));
  el("offline-log-hint").textContent = details.log_path
    ? `اللوج هنا: ${details.log_path} و ${details.service_log_path}`
    : "";
  // One explicit way out of the case the window cannot fix by itself: an older Sentra
  // service still holds the port. It is only offered for a process we can name as ours.
  const oldSentra =
    details.port_owner === "stale" ||
    (details.port_owner === "foreign" &&
      /sentra-service\.exe$/i.test(String(details.port_owner_path || "")));
  el("offline-stop-old").hidden = !oldSentra;
}

async function checkBackend() {
  try {
    await call("/health");
    backendDown = false;
    el("panel-offline").hidden = true;
    el("panel-offline").classList.remove("active");
    document.querySelectorAll(".tab").forEach((tab) => { tab.hidden = false; });
    return true;
  } catch (error) {
    const details = (await invokeShell("diagnostics")) || {};
    lastDiagnostics = details;
    await showOffline(details);
    return false;
  }
}

el("offline-retry").addEventListener("click", () => recover("restart_service", "بتحاول…"));
el("offline-stop-old").addEventListener("click", () => recover("stop_old_service", "بيوقف القديمة…"));

// One recovery path for both buttons: run the shell action, then ask the service again.
async function recover(command, label) {
  el("offline-error").hidden = true;
  el("offline-state").textContent = label;
  const details = await invokeShell(command);
  lastDiagnostics = details;
  const healthy = await checkBackend();
  if (!healthy) {
    el("offline-state").textContent = "لسه مقفولة";
    await showOffline(details || {});
  } else {
    el("offline-state").textContent = "شغالة";
    document.querySelector('[data-tab="session"]').click();
    await refreshProfile();
    await refreshSession();
  }
}

el("offline-copy").addEventListener("click", async () => {
  const details = lastDiagnostics || {};
  const text = Object.entries(details)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
  try {
    await navigator.clipboard.writeText(text);
    el("offline-state").textContent = "اتنسخ";
  } catch (error) {
    el("offline-error").textContent = text;
    el("offline-error").hidden = false;
  }
});

// ------------------------------------------------------------------ AI setup
// The assistant installs itself: the app fetches Ollama, pulls the model that fits this
// machine, and shows the percentage. Nothing here needs a console or a manual step.
const AI_PHASES = {
  idle: "لسه ما بدأش",
  checking: "بيفحص الجهاز",
  downloading: "بينزّل المشغل",
  installing: "بيسطّب",
  starting: "بيشغّل",
  pulling: "بينزّل الموديل",
  ready: "جاهز",
  offline: "مفيش إنترنت",
  failed: "وقف",
};

const METRIC_BACKENDS = {
  psutil: "قياس كامل",
  basic: "قياس أساسي",
  unavailable: "مش متاح على النظام ده",
};

const SERVICE_NAMES = {
  service: "الخدمة",
  shell: "البرنامج",
  total: "الإجمالي",
};

// Arabic units keep the number readable inside right-to-left text: Latin "MB"
// next to a percent gets reordered by the bidi algorithm and reads as garbage.
function arabicMb(mb) {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} جيجا` : `${Math.round(mb)} ميجا`;
}

function formatSize(bytes) {
  if (!bytes) return "—";
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

let aiConfig = null;

function renderAiConfig(config) {
  if (!config) return;
  aiConfig = config;
  const hosted = config.mode === "hosted";
  document.querySelectorAll('input[name="ai-mode"]').forEach((radio) => {
    radio.checked = radio.value === config.mode;
  });
  el("ai-hosted-fields").hidden = !hosted;
  if (!el("ai-key").value) el("ai-key").placeholder = config.hasKey ? `محفوظ ${config.keyHint || ""}` : "sk-…";
  if (!el("ai-model").value) el("ai-model").value = config.model || "";
  if (!el("ai-base").value) el("ai-base").value = config.baseUrl || "";
  el("ai-source-pill").textContent = hosted ? "مزوّد خارجي" : "محلي";
  el("ai-source-pill").className = `pill ${hosted ? (config.ready ? "good" : "warn") : "good"}`;
  el("ai-key-hint").textContent = config.hasKey
    ? "المفتاح محفوظ على جهازك. سيبه فاضي لو مش عايز تغيّره."
    : "المفتاح بيتحفظ على جهازك بس، ومش بيتبعت لأي حد.";
}

async function saveAiConfig() {
  const mode = document.querySelector('input[name="ai-mode"]:checked')?.value || "local";
  const body = { mode, model: el("ai-model").value, baseUrl: el("ai-base").value };
  const key = el("ai-key").value.trim();
  if (key) body.apiKey = key;
  el("ai-config-error").hidden = true;
  el("ai-config-ok").hidden = true;
  try {
    const config = await call("/ai/config", { method: "POST", body: JSON.stringify(body) });
    el("ai-key").value = "";
    renderAiConfig(config);
    el("ai-config-ok").textContent = mode === "hosted" ? "اتحفظ. جرّب المفتاح." : "اتحفظ: سينا هتشتغل على اللابتوب.";
    el("ai-config-ok").hidden = false;
    await refreshAi();
  } catch (error) {
    el("ai-config-error").textContent = String(error.message || error);
    el("ai-config-error").hidden = false;
  }
}

async function testAiKey() {
  el("ai-config-error").hidden = true;
  el("ai-config-ok").hidden = false;
  el("ai-config-ok").textContent = "بيجرّب…";
  try {
    const result = await call("/ai/test", { method: "POST", body: "{}" });
    if (result.ok) {
      el("ai-config-ok").textContent = `شغال: ${result.model || ""} رد على التجربة.`;
    } else {
      el("ai-config-ok").hidden = true;
      el("ai-config-error").textContent = `${result.message || result.reason || "فشل"} — تقدر ترجع للمحلي من فوق.`;
      el("ai-config-error").hidden = false;
    }
  } catch (error) {
    el("ai-config-ok").hidden = true;
    el("ai-config-error").textContent = String(error.message || error);
    el("ai-config-error").hidden = false;
  }
}

document.querySelectorAll('input[name="ai-mode"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    el("ai-hosted-fields").hidden = radio.value !== "hosted" || !radio.checked;
  });
});
el("ai-save").addEventListener("click", saveAiConfig);
el("ai-test").addEventListener("click", testAiKey);

function renderAi(state) {
  const phase = state.phase || "idle";
  renderAiConfig(state.config);
  el("ai-phase").textContent = AI_PHASES[phase] || phase;
  el("ai-message").textContent = state.message || "";
  el("ai-bar").style.width = `${state.percent || 0}%`;
  // Latin numbers inside Arabic text need their own direction, or the parts jump
  // around each other ("1.0 GB من 4.4 GB" reads as gibberish).
  el("ai-numbers").dir = "ltr";
  el("ai-numbers").textContent = state.totalBytes
    ? `${state.percent || 0}%  ·  ${formatSize(state.bytes)} / ${formatSize(state.totalBytes)}`
    : "";
  el("ai-model").textContent = state.reason
    ? `${state.reason} الموديل: ${state.model}`
    : "";
  const running = state.cancellable;
  el("ai-start").hidden = phase === "ready" || running;
  el("ai-start").textContent = phase === "failed" || phase === "offline" ? "جرّب تاني" : "نزّل وسطّب المساعد";
  el("ai-cancel").hidden = !running;
  el("ai-error").hidden = !state.error;
  if (state.error) el("ai-error").textContent = state.error;
  // A hosted key means nothing to install on this laptop.
  const hosted = phase === "hosted";
  el("ai-setup").hidden = hosted;
  // The tutor box only opens once there is a model behind it.
  const ready = phase === "ready" || hosted;
  el("senna-question").disabled = !ready;
  el("senna-ask").disabled = !ready;
}

async function refreshAi() {
  try {
    const state = await call("/ai");
    renderAi(state);
    return state;
  } catch (error) {
    el("ai-message").textContent = "تجهيز المساعد مش متاح دلوقتي";
    return null;
  }
}

el("ai-start").addEventListener("click", async () => {
  el("ai-error").hidden = true;
  try {
    const state = await call("/ai/start", { method: "POST", body: JSON.stringify({}) });
    renderAi(state);
    await pollAiUntilSettled();
  } catch (error) {
    el("ai-error").textContent = String(error.message || error);
    el("ai-error").hidden = false;
  }
});

el("ai-cancel").addEventListener("click", async () => {
  try {
    renderAi(await call("/ai/cancel", { method: "POST", body: JSON.stringify({}) }));
  } catch (error) {
    el("ai-error").textContent = String(error.message || error);
    el("ai-error").hidden = false;
  }
});

async function pollAiUntilSettled() {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const state = await refreshAi();
    if (!state || ["ready", "failed", "offline", "idle"].includes(state.phase)) return;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

// ------------------------------------------------------------------ tray
// The tray items must do something: "stop" opens the same stop flow the screen uses
// (the passphrase is never bypassed) and "quit" only leaves when nothing is enforced.
async function wireTray() {
  const listen = window.__TAURI__?.event?.listen;
  if (!listen) return;
  await listen("sentra://tray-stop", () => {
    document.querySelector('[data-tab="session"]').click();
    setTimeout(() => el("passphrase")?.focus(), 120);
  });
  await listen("sentra://tray-quit", async () => {
    try {
      const session = await call("/session");
      if (session.enforcing) {
        document.querySelector('[data-tab="session"]').click();
        setState("الجلسة شغالة — مينفعش تقفل", "warn");
        el("detail").textContent = "لازم توقف الجلسة بعبارة الإيقاف أو الخروج الاضطراري قبل ما تقفل البرنامج.";
        return;
      }
      await invokeShell("quit_app");
    } catch (error) {
      setState("الخدمة مش شغالة", "off");
    }
  });
}

async function refreshTab() {
  if (activeTab === "session") return refreshSession();
  if (activeTab === "curriculum") return refreshCurriculum();
  if (activeTab === "performance") return refreshPerformance();
  if (activeTab === "senna") {
    await refreshAi();
    try {
      aiConfig = await call("/ai/config");
      renderAiConfig(aiConfig);
    } catch {
      // The service is old or the route is missing: the local card still works.
    }
    return refreshSenna();
  }
  if (activeTab === "exams") return refreshExams();
  if (activeTab === "report") return refreshReport();
  return undefined;
}

(async function boot() {
  try {
    token = (await window.__TAURI__.core.invoke("local_token")) || "";
  } catch {
    // Opened as a plain file for a design check: no token, no control.
    token = "";
  }
  // The sidecar is a frozen Python program: its first start unpacks itself. The window
  // keeps asking for a few seconds before it shows the failure card.
  let ready = await checkBackend();
  for (let attempt = 0; attempt < 12 && !ready; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    ready = await checkBackend();
  }
  if (ready) {
    await refreshProfile();
    await refreshSession();
    await wireTray();
  }
  setInterval(() => {
    void refreshTab();
  }, 5000);
})();
