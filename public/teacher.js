import { Speaker, unlockAudio } from "/speech.js";

const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) e.setAttribute(k, v);
  }
  for (const k of kids) if (k !== null && k !== undefined) e.append(k);
  return e;
}
function note(id, msg, kind = "ok") {
  const b = $(id);
  b.className = `notice ${kind}`;
  b.textContent = msg;
  b.classList.toggle("hidden", !msg);
}
const fmtDate = (s) => (s ? new Date(s).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "");

let token = sessionStorage.getItem("oralfle.teacher") || "";
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(opts.headers || {}) },
  });
  if (res.status === 401) {
    const d = await res.json().catch(() => ({}));
    logout();
    throw new Error(d.error || "Session expirée : reconnectez-vous.");
  }
  if (opts.raw) { if (!res.ok) throw new Error(`Erreur ${res.status}`); return res; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

const S = { presets: [], levels: [], formats: {}, activities: [], current: null, session: null };
const speaker = new Speaker();

// ---------------------------------------------------------------- auth

$("loginBtn").addEventListener("click", login);
$("pw").addEventListener("keydown", (e) => { if (e.key === "Enter") login(); });
$("logoutBtn").addEventListener("click", logout);

async function login() {
  token = $("pw").value;
  note("loginError", "");
  try {
    const r = await api("/api/teacher/check");
    sessionStorage.setItem("oralfle.teacher", token);
    start(r);
  } catch (e) {
    note("loginError", e.message, "bad");
  }
}
function logout() {
  token = "";
  sessionStorage.removeItem("oralfle.teacher");
  $("app").classList.add("hidden");
  $("login").classList.remove("hidden");
  $("logoutBtn").classList.add("hidden");
}

async function start(check) {
  $("login").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("logoutBtn").classList.remove("hidden");
  $("modeBadge").textContent = check.mock ? "Mode test (sans IA)" : (check.anthropicKey ? "" : "⚠ Clé API Anthropic manquante");
  const p = await api("/api/teacher/presets");
  S.presets = p.presets; S.levels = p.levels; S.formats = p.formats;
  $("presetSel").replaceChildren(
    el("option", { value: "" }, "Activité vide"),
    ...S.presets.map((x, i) => el("option", { value: String(i) }, `${x.level} · ${x.title}`)),
  );
  $("f-level").replaceChildren(...S.levels.map((l) => el("option", { value: l }, l)));
  $("f-format").replaceChildren(...Object.entries(S.formats).map(([k, v]) => el("option", { value: k }, v)));
  speaker.init();
  await loadActivities();
}

if (token) api("/api/teacher/check").then(start).catch(() => logout());

// ---------------------------------------------------------------- activities

async function loadActivities(selectCode) {
  const r = await api("/api/teacher/activities");
  S.activities = r.activities;
  const list = $("actList");
  list.replaceChildren(...S.activities.map((a) => el("button", {
    class: S.current?.code === a.code ? "sel" : "",
    onclick: () => openActivity(a.code),
  }, el("span", {}, el("strong", {}, a.title), el("br"), el("small", { class: "muted" }, `${a.level} · ${a.code}${a.active ? "" : " · fermée"}`)),
  el("small", { class: "muted", title: "conversations (à noter)" }, `${a.n_sessions}${a.n_to_grade ? ` (${a.n_to_grade})` : ""}`))));
  if (!S.activities.length) list.append(el("p", { class: "muted" }, "Aucune activité pour l'instant."));
  if (selectCode) openActivity(selectCode);
}

$("newBtn").addEventListener("click", async () => {
  const i = $("presetSel").value;
  const base = i === "" ? {
    title: "Nouvelle activité", level: "A2", format: "free", rubric: [
      { id: "tache", name: "Réalisation de la tâche", max: 5, description: "" },
      { id: "interaction", name: "Interaction", max: 5, description: "" },
      { id: "langue", name: "Lexique et grammaire", max: 8, description: "" },
      { id: "phonologie", name: "Prononciation et fluidité", max: 2, description: "" },
    ],
  } : S.presets[Number(i)];
  const r = await api("/api/teacher/activities", { method: "POST", body: JSON.stringify(base) });
  await loadActivities(r.code);
  switchTab("edit");
});

async function openActivity(code) {
  const r = await api(`/api/teacher/activities/${code}`);
  S.current = { code, active: r.active, data: r.activity };
  for (const b of $("actList").children) b.classList?.remove("sel");
  [...$("actList").children].find((b) => b.textContent.includes(code))?.classList.add("sel");
  $("empty").classList.add("hidden");
  $("sessView").classList.add("hidden");
  $("actView").classList.remove("hidden");
  renderHeader();
  fillForm(r.activity);
  loadSessions();
}

function renderHeader() {
  const { code, active, data } = S.current;
  $("avTitle").textContent = data.title;
  $("avCode").textContent = code;
  $("avState").textContent = active ? "ouverte" : "fermée";
  $("avLink").value = `${location.origin}/?a=${code}`;
  $("toggleActive").textContent = active ? "Fermer l'activité (plus de nouvelles conversations)" : "Rouvrir l'activité";
}

$("copyLink").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("avLink").value); $("copyLink").textContent = "Copié ✓"; }
  catch { $("avLink").select(); }
  setTimeout(() => { $("copyLink").textContent = "Copier"; }, 1500);
});

for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => switchTab(b.dataset.tab));
function switchTab(t) {
  for (const b of document.querySelectorAll(".tabs button")) b.classList.toggle("sel", b.dataset.tab === t);
  $("tab-sessions").classList.toggle("hidden", t !== "sessions");
  $("tab-edit").classList.toggle("hidden", t !== "edit");
}

// ---------- editor

const FIELDS = ["title", "level", "format", "aiRole", "studentRole", "scenario", "studentInstructions", "studentInstructionsEn", "aiBehavior", "openingLine", "correction", "speechRate", "showAiText", "minTurns", "maxTurns", "timeLimitMin", "feedbackToStudent"];
const CHECKS = ["allowEnglishHelp", "allowTyping", "recordAudio", "pronunciation"];

function fillForm(a) {
  for (const f of FIELDS) $(`f-${f}`).value = a[f] ?? "";
  for (const f of CHECKS) $(`f-${f}`).checked = !!a[f];
  $("f-goals").value = (a.goals || []).join("\n");
  $("rateOut").textContent = a.speechRate;
  $("rubricRows").replaceChildren();
  for (const c of a.rubric) addCritRow(c);
  updateRubricTotal();
  note("saveMsg", "");
}

function addCritRow(c = { id: "", name: "", description: "", max: 4 }) {
  const row = el("div", { class: "rubric-row" },
    el("input", { type: "text", value: c.name, "data-k": "name", "aria-label": "Nom du critère" }),
    el("textarea", { "data-k": "description", "aria-label": "Descripteur", style: "min-height:44px" }, c.description || ""),
    el("input", { type: "number", value: c.max, min: "0.5", step: "0.5", "data-k": "max", "aria-label": "Points", oninput: updateRubricTotal }),
    el("button", { class: "small danger", title: "Supprimer", onclick: () => { row.remove(); updateRubricTotal(); } }, "✕"),
  );
  row.dataset.id = c.id || "";
  $("rubricRows").append(row);
}
$("addCrit").addEventListener("click", () => { addCritRow(); updateRubricTotal(); });
function updateRubricTotal() {
  const t = [...$("rubricRows").children].reduce((n, r) => n + (Number(r.querySelector('[data-k="max"]').value) || 0), 0);
  $("rubricTotal").textContent = `Total : ${t} points`;
}
$("f-speechRate").addEventListener("input", () => { $("rateOut").textContent = $("f-speechRate").value; });
$("testVoice").addEventListener("click", () => {
  unlockAudio();
  const line = $("f-openingLine").value || "Bonjour ! Voici la vitesse à laquelle je parlerai pendant la conversation.";
  speaker.speak(line, Number($("f-speechRate").value));
});

function readForm() {
  const a = {};
  for (const f of FIELDS) a[f] = $(`f-${f}`).value;
  for (const f of CHECKS) a[f] = $(`f-${f}`).checked;
  for (const f of ["speechRate", "minTurns", "maxTurns", "timeLimitMin"]) a[f] = Number(a[f]);
  a.goals = $("f-goals").value.split("\n").map((s) => s.trim()).filter(Boolean);
  a.rubric = [...$("rubricRows").children].map((r, i) => ({
    id: r.dataset.id || slug(r.querySelector('[data-k="name"]').value) || `c${i + 1}`,
    name: r.querySelector('[data-k="name"]').value.trim(),
    description: r.querySelector('[data-k="description"]').value.trim(),
    max: Number(r.querySelector('[data-k="max"]').value) || 1,
  })).filter((c) => c.name);
  return a;
}
const slug = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30);

$("saveBtn").addEventListener("click", async () => {
  const a = readForm();
  if (a.minTurns > a.maxTurns) return note("saveMsg", "Le minimum d'échanges dépasse le maximum.", "bad");
  if (!a.rubric.length) return note("saveMsg", "Ajoutez au moins un critère.", "bad");
  try {
    const r = await api(`/api/teacher/activities/${S.current.code}`, { method: "PUT", body: JSON.stringify({ activity: a }) });
    S.current.data = r.activity;
    fillForm(r.activity);
    renderHeader();
    note("saveMsg", "Enregistré ✓", "ok");
    loadActivities();
  } catch (e) { note("saveMsg", e.message, "bad"); }
});

$("toggleActive").addEventListener("click", async () => {
  const r = await api(`/api/teacher/activities/${S.current.code}`, { method: "PUT", body: JSON.stringify({ activity: S.current.data, active: !S.current.active }) });
  S.current.active = r.active;
  renderHeader();
  loadActivities();
});
$("tryBtn").addEventListener("click", () => window.open(`/?a=${S.current.code}`, "_blank"));
$("deleteAct").addEventListener("click", async () => {
  if (!confirm(`Supprimer définitivement « ${S.current.data.title} » et toutes ses conversations ?`)) return;
  await api(`/api/teacher/activities/${S.current.code}`, { method: "DELETE" });
  S.current = null;
  $("actView").classList.add("hidden");
  $("empty").classList.remove("hidden");
  loadActivities();
});

// ---------- sessions list

const STATUS = { active: "en cours", finished: "terminée", evaluated: "évaluée par l'IA", error: "erreur" };
async function loadSessions() {
  const r = await api(`/api/teacher/activities/${S.current.code}/sessions`);
  const t = $("sessTable");
  t.replaceChildren(el("tr", {}, ...["Étudiant", "Date", "Échanges", "Statut", "Proposition IA", "Note finale"].map((h) => el("th", {}, h))));
  for (const s of r.sessions) {
    t.append(el("tr", { class: "clickable", onclick: () => openSession(s.id), tabindex: "0", onkeydown: (e) => { if (e.key === "Enter") openSession(s.id); } },
      el("td", {}, el("strong", {}, s.student_name), s.student_id ? el("small", { class: "muted" }, ` ${s.student_id}`) : null),
      el("td", {}, fmtDate(s.started_at)),
      el("td", {}, String(s.turns)),
      el("td", {}, STATUS[s.status] || s.status),
      el("td", { class: "score" }, s.ai_total !== null && s.ai_total !== undefined ? `${s.ai_total}/${s.ai_max}` : "—"),
      el("td", { class: "score" }, s.final_grade !== null && s.final_grade !== undefined ? String(s.final_grade) : el("span", { class: "muted" }, "à noter")),
    ));
  }
  $("sessCount").textContent = `${r.sessions.length} conversation(s)`;
  if (!r.sessions.length) t.append(el("tr", {}, el("td", { colspan: "6", class: "muted" }, "Aucune conversation. Partagez le lien ou le code avec vos étudiants.")));
}
$("refreshSessions").addEventListener("click", loadSessions);
$("exportCsv").addEventListener("click", async (e) => {
  e.preventDefault();
  const res = await api(`/api/teacher/activities/${S.current.code}/export.csv`, { raw: true });
  const url = URL.createObjectURL(await res.blob());
  el("a", { href: url, download: `oral-${S.current.code}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

// ---------------------------------------------------------------- one session

async function openSession(id) {
  const r = await api(`/api/teacher/sessions/${id}`);
  S.session = r;
  $("actView").classList.add("hidden");
  $("sessView").classList.remove("hidden");
  window.scrollTo(0, 0);
  renderSession();
}
$("backBtn").addEventListener("click", () => {
  $("sessView").classList.add("hidden");
  $("actView").classList.remove("hidden");
  loadSessions();
  loadActivities();
});

function renderSession() {
  const { session: s, audio, rubric } = S.session;
  $("svTitle").textContent = `${s.student_name}${s.student_id ? ` (${s.student_id})` : ""}`;
  const mins = s.finished_at ? ((new Date(s.finished_at) - new Date(s.started_at)) / 60000).toFixed(1) : null;
  $("svMeta").textContent = `${fmtDate(s.started_at)} · ${s.turns} échanges${mins ? ` · ${mins} min` : ""} · ${STATUS[s.status] || s.status}`;

  // transcript
  const audioTurns = new Set(audio.map((a) => a.turn));
  const box = $("svTranscript");
  box.replaceChildren();
  let turn = 0;
  for (const m of s.transcript) {
    if (m.role === "ai") box.append(el("div", { class: "bubble ai" }, el("span", { class: "who" }, "IA"), m.text));
    else if (m.role === "help") box.append(el("div", { class: "bubble help" }, el("span", { class: "who" }, m.kind === "hint" ? "Aide demandée (piste)" : "Aide demandée (traduction)"), m.text));
    else if (m.role === "student") {
      turn++;
      const low = typeof m.confidence === "number" && m.confidence > 0 && m.confidence < 0.7;
      const meta = [];
      if (m.typed) meta.push("tapé au clavier");
      if (typeof m.confidence === "number" && m.confidence > 0) meta.push(`confiance ${Math.round(m.confidence * 100)} %`);
      const b = el("div", { class: "bubble me" },
        el("span", { class: "who" }, `Étudiant · ${turn}${meta.length ? ` · ${meta.join(" · ")}` : ""}`),
        el("span", { class: low ? "lowconf" : "" }, m.text || "(rien entendu)"));
      if (m.alternatives?.length) b.append(el("br"), el("small", { class: "muted" }, `autres transcriptions possibles : ${m.alternatives.join(" / ")}`));
      if (audioTurns.has(turn)) {
        const t = turn;
        b.append(el("br"), el("button", { class: "small", onclick: (e) => playAudio(s.id, t, e.currentTarget) }, "▶ Écouter"));
      }
      box.append(b);
    }
  }

  // grading grid
  const ev = s.ai_evaluation;
  const ts = s.teacher_scores || {};
  $("svEvalMeta").textContent = ev
    ? `Proposition de l'IA : ${ev.total}/${ev.max} · fiabilité ${ev.reliability || "?"}${ev.reliability_reason ? ` (${ev.reliability_reason})` : ""}`
    : "Pas encore d'évaluation IA.";
  const grid = $("svGrid");
  grid.replaceChildren(el("tr", {}, el("th", {}, "Critère"), el("th", {}, "IA"), el("th", {}, "Votre note")));
  for (const c of rubric) {
    const ai = ev?.criteria?.find((x) => x.id === c.id);
    const val = ts[c.id] ?? ai?.score ?? "";
    const input = el("input", { type: "number", min: "0", max: String(c.max), step: "0.5", value: String(val), "data-id": c.id, style: "width:90px", oninput: sumScores, "aria-label": c.name });
    grid.append(el("tr", {},
      el("td", {}, el("strong", {}, c.name), ai?.justification ? el("div", { class: "muted" }, el("small", {}, ai.justification)) : null,
        ai?.evidence?.length ? el("div", {}, el("small", { class: "muted" }, "« " + ai.evidence.join(" » · « ") + " »")) : null),
      el("td", { class: "score" }, ai ? `${ai.score}/${c.max}` : "—"),
      el("td", {}, input, el("small", { class: "muted" }, ` /${c.max}`)),
    ));
  }
  grid.append(el("tr", {}, el("td", {}, el("strong", {}, "Somme")), el("td", { class: "score" }, ev ? `${ev.total}/${ev.max}` : ""), el("td", { class: "score", id: "svSum" })));
  sumScores();
  $("svFinal").value = s.final_grade ?? "";
  $("svComment").value = s.teacher_comment ?? "";
  note("svSaveMsg", "");

  // details
  const d = $("svDetails");
  d.replaceChildren(el("h2", {}, "Détails de l'évaluation IA"));
  if (!ev) { d.append(el("p", { class: "muted" }, "Lancez l'évaluation IA avec le bouton ci-dessus.")); return; }
  if (ev.comment_teacher) d.append(el("h3", {}, "Pour l'enseignant"), el("p", {}, ev.comment_teacher));
  if (ev.pronunciation_notes) d.append(el("h3", {}, "Prononciation (indications)"), el("p", {}, ev.pronunciation_notes));
  if (ev.strengths?.length) d.append(el("h3", {}, "Points forts"), el("ul", { class: "tight" }, ...ev.strengths.map((x) => el("li", {}, x))));
  if (ev.improvements?.length) d.append(el("h3", {}, "À travailler"), el("ul", { class: "tight" }, ...ev.improvements.map((x) => el("li", {}, x))));
  if (ev.errors?.length) {
    const t = el("table", {}, el("tr", {}, el("th", {}, "Dit"), el("th", {}, "Correction"), el("th", {}, "Explication")));
    for (const e of ev.errors) t.append(el("tr", {}, el("td", {}, e.quote), el("td", {}, el("strong", {}, e.correction)), el("td", {}, e.explanation)));
    d.append(el("h3", {}, "Erreurs relevées"), t);
  }
  if (ev.comment_student) d.append(el("h3", {}, "Commentaire montré à l'étudiant"), el("p", {}, ev.comment_student));
  d.append(el("p", { class: "muted" }, el("small", {}, `Généré le ${fmtDate(ev.generated_at)} · ${ev.model}`)));
}

function sumScores() {
  let sum = 0, max = 0;
  for (const i of $("svGrid").querySelectorAll("input")) { sum += Number(i.value) || 0; max += Number(i.max) || 0; }
  const cell = $("svSum");
  if (cell) cell.textContent = `${sum}/${max}`;
  return sum;
}
$("svUseSum").addEventListener("click", () => { $("svFinal").value = sumScores(); });

async function playAudio(id, turn, btn) {
  btn.disabled = true;
  try {
    const res = await api(`/api/teacher/sessions/${id}/audio/${turn}`, { raw: true });
    const url = URL.createObjectURL(await res.blob());
    const a = el("audio", { controls: "", src: url });
    btn.replaceWith(a);
    a.play().catch(() => {});
  } catch (e) { btn.textContent = e.message; }
}

$("svSave").addEventListener("click", async () => {
  const scores = {};
  for (const i of $("svGrid").querySelectorAll("input")) if (i.value !== "") scores[i.dataset.id] = Number(i.value);
  let finalGrade = $("svFinal").value;
  if (finalGrade === "") { finalGrade = sumScores(); $("svFinal").value = finalGrade; }
  try {
    await api(`/api/teacher/sessions/${S.session.session.id}/grade`, {
      method: "PUT", body: JSON.stringify({ scores, finalGrade: Number(finalGrade), comment: $("svComment").value }),
    });
    note("svSaveMsg", "Note enregistrée ✓", "ok");
  } catch (e) { note("svSaveMsg", e.message, "bad"); }
});
$("svReeval").addEventListener("click", async () => {
  const b = $("svReeval");
  b.disabled = true; b.textContent = "Évaluation en cours…";
  try {
    await api(`/api/teacher/sessions/${S.session.session.id}/evaluate`, { method: "POST", body: "{}" });
    await openSession(S.session.session.id);
  } catch (e) { note("svSaveMsg", e.message, "bad"); }
  finally { b.disabled = false; b.textContent = "Relancer l'évaluation IA"; }
});
$("svDelete").addEventListener("click", async () => {
  if (!confirm("Supprimer cette conversation (transcription, audio et notes) ?")) return;
  await api(`/api/teacher/sessions/${S.session.session.id}`, { method: "DELETE" });
  $("backBtn").click();
});
