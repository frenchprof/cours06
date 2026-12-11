import { createAvatar } from "/avatar.js";
import { renderScene, SCENES } from "/scenes.js";
import { previewVoice } from "/voice.js";

const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) e.setAttribute(k, v);
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}
function note(id, msg, kind = "ok") {
  const b = $(id);
  b.className = `notice ${kind}`;
  b.textContent = msg;
  b.classList.toggle("hidden", !msg);
}
const fmtDate = (s) => (s ? new Date(s).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" }) : "");
const opts = (sel, entries, keep) => {
  const cur = keep ?? sel.value;
  sel.replaceChildren(...entries.map(([v, t]) => el("option", { value: v }, t)));
  if (cur !== undefined && entries.some(([v]) => String(v) === String(cur))) sel.value = cur;
};

let token = sessionStorage.getItem("oralfle.teacher") || "";
async function api(path, o = {}) {
  const res = await fetch(path, {
    ...o,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(o.headers || {}) },
  });
  if (res.status === 401) {
    const d = await res.json().catch(() => ({}));
    logout();
    throw new Error(d.error || "Your session has expired: please log in again.");
  }
  if (o.raw) { if (!res.ok) throw new Error(`Error ${res.status}`); return res; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

const S = { presets: [], levels: [], formats: {}, catalog: null, features: {}, activities: [], current: null, session: null };
const LEVEL_ORDER = ["A1", "A2", "B1", "B2", "C1"];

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
  $("usageBtn").classList.add("hidden");
}

async function start(check) {
  $("login").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("logoutBtn").classList.remove("hidden");
  $("usageBtn").classList.remove("hidden");
  S.features = check.features || {};
  $("modeBadge").textContent = check.mock ? "⚠ Rehearsal mode: AI switched off (MOCK_AI=1), replies are canned" : (check.anthropicKey ? "" : "⚠ Anthropic API key missing");
  const p = await api("/api/teacher/presets");
  S.presets = p.presets; S.levels = p.levels; S.formats = p.formats; S.catalog = p.catalog;
  setupEditor();
  $("presetSel").replaceChildren(
    el("option", { value: "" }, "Blank activity"),
    ...S.presets.map((x, i) => el("option", { value: String(i) }, `${x.level} · ${x.title}${x.persona?.name ? ` (${x.persona.name})` : ""}`)),
  );
  await loadActivities();
}

if (token) api("/api/teacher/check").then(start).catch(() => logout());

// ---------------------------------------------------------------- activities

async function loadActivities(selectCode) {
  const r = await api("/api/teacher/activities");
  S.activities = r.activities;
  const list = $("actList");
  list.replaceChildren(...S.activities.map((a) => el("button", {
    class: S.current?.code === a.code ? "sel" : "", "data-code": a.code,
    onclick: () => openActivity(a.code),
  }, el("span", {}, el("strong", {}, a.title), el("br"),
    el("small", { class: "muted" }, `${a.level} · ${a.code}${a.persona?.name ? ` · ${a.persona.name}` : ""}${a.active ? "" : " · closed"}`)),
  el("small", { class: "muted", title: "conversations (to grade)" }, `${a.n_sessions}${a.n_to_grade ? ` (${a.n_to_grade} to grade)` : ""}`))));
  if (!S.activities.length) list.append(el("p", { class: "muted" }, "No activities yet."));
  if (selectCode) openActivity(selectCode);
}

$("newBtn").addEventListener("click", async () => {
  const i = $("presetSel").value;
  const base = i === "" ? {
    title: "New activity", level: "A2", format: "roleplay", scene: "salon",
    persona: { name: "Camille", gender: "female", age: 30, role: "", relationship: "friend", traits: ["warm"] },
    rubric: [
      { id: "tache", name: "Task completion", max: 5, description: "" },
      { id: "interaction", name: "Interaction", max: 5, description: "" },
      { id: "langue", name: "Vocabulary and grammar", max: 8, description: "" },
      { id: "phonologie", name: "Pronunciation and fluency", max: 2, description: "" },
    ],
  } : S.presets[Number(i)];
  const r = await api("/api/teacher/activities", { method: "POST", body: JSON.stringify(base) });
  await loadActivities(r.code);
  switchTab("edit");
});

function showMain(id) {
  for (const v of ["empty", "actView", "sessView", "usageView"]) $(v).classList.toggle("hidden", v !== id);
}

async function openActivity(code) {
  const r = await api(`/api/teacher/activities/${code}`);
  S.current = { code, active: r.active, data: r.activity, evaluated: r.evaluated };
  for (const b of $("actList").querySelectorAll("button")) b.classList.toggle("sel", b.dataset.code === code);
  showMain("actView");
  renderHeader();
  fillForm(r.activity);
  loadSessions();
}

function renderHeader() {
  const { code, active, data } = S.current;
  $("avTitle").textContent = data.title;
  $("avCode").textContent = code;
  $("avState").textContent = active ? "open" : "closed";
  $("avLink").value = `${location.origin}/?a=${code}`;
  $("toggleActive").textContent = active ? "Close the activity (no new conversations)" : "Reopen the activity";
}

$("copyLink").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("avLink").value); $("copyLink").textContent = "Copied ✓"; }
  catch { $("avLink").select(); }
  setTimeout(() => { $("copyLink").textContent = "Copy"; }, 1500);
});

for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => switchTab(b.dataset.tab));
function switchTab(t) {
  for (const b of document.querySelectorAll(".tabs button")) b.classList.toggle("sel", b.dataset.tab === t);
  $("tab-sessions").classList.toggle("hidden", t !== "sessions");
  $("tab-edit").classList.toggle("hidden", t !== "edit");
  if (t === "edit") refreshPreview();
}

// ---------------------------------------------------------------- editor

const FIELDS = ["title", "level", "format", "scene", "aiRole", "studentRole", "scenario", "studentInstructions", "studentInstructionsEn",
  "aiBehavior", "openingLine", "correction", "speechRate", "showAiText", "minTurns", "maxTurns", "timeLimitMin", "feedbackToStudent",
  "feedbackLanguage", "avatarMode", "voiceEngine"];
const CHECKS = ["allowEnglishHelp", "allowTyping", "recordAudio", "recordConversation", "pronunciation", "oneAttempt"];
const SKIN = [[1, "1 · Very light"], [2, "2 · Light"], [3, "3 · Medium"], [4, "4 · Tan / olive"], [5, "5 · Brown"], [6, "6 · Dark brown"]];
const LABELS = {
  hair: { short: "Short", medium: "Medium", long: "Long", curly: "Curly", coily: "Coily / afro", bun: "Bun", braids: "Braids", bald: "Bald", headscarf: "Headscarf" },
  hairColor: { black: "Black", brown: "Brown", auburn: "Auburn", blonde: "Blonde", grey: "Grey", white: "White" },
  facialHair: { none: "None", stubble: "Stubble", moustache: "Moustache", beard: "Beard" },
  outfit: { auto: "Automatic (from the role)", apron: "Apron", suit: "Suit", casual: "Casual", smart: "Smart", medical: "White coat", uniform: "Uniform", cardigan: "Cardigan" },
};
const EXPRESSIONS = [["neutral", "Neutral"], ["smile", "Smile"], ["surprised", "Surprised"], ["skeptical", "Sceptical"], ["concerned", "Concerned"]];

let traitsSel = [], grammarSel = [], functionsSel = [];
const pv = { scene: null, avatar: null };

function setupEditor() {
  const c = S.catalog;
  opts($("f-level"), S.levels.map((l) => [l, l]));
  opts($("f-format"), Object.entries(S.formats));
  opts($("f-scene"), c.scenes.map((id) => [id, SCENES[id]?.label || id]));
  opts($("p-relationship"), Object.entries(c.relationships));
  opts($("p-seniority"), Object.entries(c.seniority));
  opts($("p-variety"), Object.entries(c.varieties).map(([k, v]) => [k, v[0]]));
  opts($("a-skin"), SKIN);
  for (const k of ["hair", "hairColor", "facialHair", "outfit"]) opts($(`a-${k}`), c.appearance[k].map((v) => [v, LABELS[k][v] || v]));
  $("pvExpr").replaceChildren(...EXPRESSIONS.map(([v, t]) => el("button", { class: "small", type: "button", onclick: () => tryExpression(v) }, t)));
  $("avatarModeHint").textContent = S.features.liveavatar ? (S.features.liveavatarSandbox ? "LiveAvatar is in sandbox mode: one test avatar, 1-minute sessions." : "") : "Photoreal avatars need a LiveAvatar API key on the server (see README).";
  $("voiceEngineHint").textContent = S.features.elevenlabs ? "" : "Realistic voices need an ElevenLabs API key on the server (see README).";
  for (const o of $("f-avatarMode").options) if (o.value === "photoreal") o.disabled = !S.features.liveavatar;
  for (const o of $("f-voiceEngine").options) if (o.value === "elevenlabs") o.disabled = !S.features.elevenlabs;
}

function chipPicker(container, entries, selected, max, onChange) {
  container.replaceChildren(...entries.map(([id, label, title]) => {
    const on = selected.includes(id);
    return el("button", {
      type: "button", class: `chip toggle${on ? " on" : ""}`, title: title || "", "aria-pressed": String(on),
      onclick: () => {
        const i = selected.indexOf(id);
        if (i >= 0) selected.splice(i, 1);
        else if (selected.length < max) selected.push(id);
        onChange();
      },
    }, label);
  }));
}

function renderTraits() {
  chipPicker($("p-traits"), Object.entries(S.catalog.traits).map(([id, [label, how]]) => [id, label, how]), traitsSel, 4, () => { renderTraits(); });
}

function levelOk(itemLevel) {
  if ($("showAllFocus").checked) return true;
  const cur = LEVEL_ORDER.indexOf($("f-level").value);
  return LEVEL_ORDER.indexOf(itemLevel) <= cur + 1;
}
function renderFocus() {
  const g = Object.entries(S.catalog.grammar).filter(([id, v]) => grammarSel.includes(id) || levelOk(v[2]))
    .map(([id, [en, fr, lvl]]) => [id, `${en} · ${lvl}`, fr]);
  const f = Object.entries(S.catalog.functions).filter(([id, v]) => functionsSel.includes(id) || levelOk(v[2]))
    .map(([id, [en, fr, lvl]]) => [id, `${en} · ${lvl}`, fr]);
  chipPicker($("focusGrammar"), g, grammarSel, 6, renderFocus);
  chipPicker($("focusFunctions"), f, functionsSel, 6, renderFocus);
}
$("showAllFocus").addEventListener("change", renderFocus);
$("f-level").addEventListener("change", renderFocus);

// Hands-free turn-taking: the default pause follows the level unless the teacher changed it.
const PAUSE_BY_LEVEL = { A1: 2.5, A2: 2.2, B1: 1.8, B2: 1.5, C1: 1.3 };
let lastLevel = "";
function updateTurnTaking() { $("f-pauseSec").disabled = $("f-turnTaking").value === "tap"; }
$("f-turnTaking").addEventListener("change", updateTurnTaking);
$("f-level").addEventListener("change", () => {
  const lvl = $("f-level").value;
  if (Number($("f-pauseSec").value) === PAUSE_BY_LEVEL[lastLevel]) $("f-pauseSec").value = PAUSE_BY_LEVEL[lvl] ?? 1.8;
  lastLevel = lvl;
});

function fillForm(a) {
  for (const f of FIELDS) $(`f-${f}`).value = a[f] ?? "";
  for (const f of CHECKS) $(`f-${f}`).checked = !!a[f];
  $("f-goals").value = (a.goals || []).join("\n");
  $("rateOut").textContent = a.speechRate;
  $("f-turnTaking").value = a.turnTaking === "tap" ? "tap" : "auto";
  $("f-pauseSec").value = a.pauseSec ?? PAUSE_BY_LEVEL[a.level] ?? 1.8;
  lastLevel = a.level;
  updateTurnTaking();
  const p = a.persona;
  for (const k of ["name", "gender", "age", "role", "relationship", "seniority", "register", "variety"]) $(`p-${k}`).value = p[k] ?? "";
  for (const k of ["skin", "hair", "hairColor", "facialHair", "outfit"]) $(`a-${k}`).value = p.appearance[k];
  $("a-glasses").checked = !!p.appearance.glasses;
  traitsSel = [...p.traits];
  renderTraits();
  setSelectValue($("p-elevenVoice"), p.voice?.elevenVoiceId || "", p.voice?.elevenVoiceId);
  setSelectValue($("p-liveAvatar"), p.liveAvatarId || "", p.liveAvatarId);
  setSelectValue($("p-liveVoice"), p.liveAvatarVoiceId || "", p.liveAvatarVoiceId);
  grammarSel = [...a.focus.grammar];
  functionsSel = [...a.focus.functions];
  $("focus-vocabulary").value = a.focus.vocabulary || "";
  $("focus-intensity").value = a.focus.intensity;
  renderFocus();
  fillProps(a.props);
  $("rubricRows").replaceChildren();
  for (const c of a.rubric) addCritRow(c);
  updateRubricTotal();
  updateModeBoxes();
  note("saveMsg", "");
  $("rubricWarn").classList.add("hidden");
  refreshPreview();
}

// Keeps a stored id selectable even before the remote list is loaded.
function setSelectValue(sel, value, label) {
  if (value && ![...sel.options].some((o) => o.value === value)) sel.append(el("option", { value }, `${label} (saved)`));
  sel.value = value;
}

// ---------- props board

function fillProps(props) {
  $("props-title").value = props?.title || "";
  $("propsRows").replaceChildren();
  for (const i of props?.items || []) addPropRow(i);
}
function addPropRow(i = { label: "", value: "" }) {
  const row = el("div", { class: "prop-row" },
    el("input", { type: "text", value: i.label, "data-k": "label", placeholder: "Café", "aria-label": "Item", oninput: refreshPreviewSoon }),
    el("input", { type: "text", value: i.value, "data-k": "value", placeholder: "2,50 €", "aria-label": "Value", oninput: refreshPreviewSoon }),
    el("button", { class: "small danger", type: "button", title: "Remove", onclick: () => { row.remove(); refreshPreview(); } }, "✕"),
  );
  $("propsRows").append(row);
}
function readProps() {
  const items = [...$("propsRows").children].map((r) => ({
    label: r.querySelector('[data-k="label"]').value.trim(), value: r.querySelector('[data-k="value"]').value.trim(),
  })).filter((i) => i.label);
  return items.length ? { title: $("props-title").value.trim(), items } : null;
}
$("propsAdd").addEventListener("click", () => { addPropRow(); $("propsWrap").open = true; });
$("propsClear").addEventListener("click", () => { fillProps(null); refreshPreview(); });
$("propsDefault").addEventListener("click", () => {
  const d = SCENES[$("f-scene").value]?.defaultProps;
  if (!d) { note("saveMsg", "This scene has no sample board.", "bad"); return; }
  fillProps(d);
  $("propsWrap").open = true;
  refreshPreview();
});
$("props-title").addEventListener("input", () => refreshPreviewSoon());

// ---------- live preview

function readPersona() {
  return {
    name: $("p-name").value.trim(), gender: $("p-gender").value, age: Number($("p-age").value) || 35,
    role: $("p-role").value.trim(), relationship: $("p-relationship").value, seniority: $("p-seniority").value,
    traits: [...traitsSel], register: $("p-register").value, variety: $("p-variety").value,
    appearance: {
      skin: Number($("a-skin").value), hair: $("a-hair").value, hairColor: $("a-hairColor").value,
      facialHair: $("a-facialHair").value, glasses: $("a-glasses").checked, outfit: $("a-outfit").value,
    },
    voice: { elevenVoiceId: $("p-elevenVoice").value },
    liveAvatarId: $("p-liveAvatar").value, liveAvatarVoiceId: $("p-liveVoice").value,
  };
}

function refreshPreview() {
  if (!S.catalog || $("tab-edit").classList.contains("hidden")) return;
  const box = $("pvStage");
  const persona = readPersona();
  const scene = $("f-scene").value;
  const props = readProps();
  const showAvatar = $("f-avatarMode").value !== "none";
  if (!pv.scene) {
    pv.avatar = createAvatar(box, persona);
    pv.scene = renderScene(box, scene, props);
  } else {
    pv.avatar.update(persona);
    pv.scene.update(scene, props);
  }
  box.querySelector(".av-layer")?.classList.toggle("hidden", !showAvatar);
}
let pvTimer = 0;
function refreshPreviewSoon() { clearTimeout(pvTimer); pvTimer = setTimeout(refreshPreview, 150); }
for (const id of ["p-gender", "p-age", "p-role", "a-skin", "a-hair", "a-hairColor", "a-facialHair", "a-outfit", "a-glasses", "f-scene", "f-avatarMode"]) {
  $(id).addEventListener("input", refreshPreviewSoon);
  $(id).addEventListener("change", refreshPreviewSoon);
}
function tryExpression(e) {
  pv.avatar?.setExpression(e);
}

$("previewVoiceBtn").addEventListener("click", async () => {
  const out = $("previewVoiceOut");
  const engine = $("f-voiceEngine").value;
  const persona = readPersona();
  const text = $("f-openingLine").value.replace(/^\s*\[[a-z]+\]\s*/i, "") || undefined;
  out.textContent = "Playing…";
  const r = await previewVoice({
    engine, persona, text, rate: Number($("f-speechRate").value), avatar: pv.avatar,
    ttsUrl: "/api/teacher/tts", headers: { authorization: `Bearer ${token}` },
  });
  out.textContent = r.fellBack ? `Realistic voice failed (${r.error}); played the device voice instead.`
    : engine === "browser" ? (r.voiceName ? `Device voice: ${r.voiceName}. Students hear their own device's French voice.` : "No French voice on this device.") : "";
});

function updateModeBoxes() {
  $("elevenBox").classList.toggle("hidden", $("f-voiceEngine").value !== "elevenlabs");
  $("liveBox").classList.toggle("hidden", $("f-avatarMode").value !== "photoreal");
}
$("f-voiceEngine").addEventListener("change", updateModeBoxes);
$("f-avatarMode").addEventListener("change", updateModeBoxes);

$("loadVoices").addEventListener("click", async () => {
  const b = $("loadVoices");
  b.disabled = true;
  try {
    const r = await api("/api/teacher/voices");
    const cur = $("p-elevenVoice").value;
    opts($("p-elevenVoice"), [["", "Automatic (matches gender and age)"],
      ...r.voices.map((v) => [v.voice_id, `${v.french ? "🇫🇷 " : ""}${v.name}${v.gender ? ` · ${v.gender}` : ""}${v.age ? ` · ${String(v.age).replace("_", " ")}` : ""}${v.accent ? ` · ${v.accent}` : ""}`])], cur);
    b.textContent = `${r.voices.length} voices loaded`;
  } catch (e) { b.textContent = e.message; }
  finally { b.disabled = false; }
});

$("loadLive").addEventListener("click", async () => {
  const b = $("loadLive");
  b.disabled = true;
  $("liveMsg").textContent = "Loading…";
  try {
    const r = await api("/api/teacher/liveavatar");
    opts($("p-liveAvatar"), [["", "(choose)"], ...r.avatars.map((a) => [a.id, `${a.name}${a.is_custom ? " (yours)" : ""}`])], $("p-liveAvatar").value);
    opts($("p-liveVoice"), [["", "The avatar's own voice"], ...r.voices.map((v) => [v.id, `${v.name}${v.language ? ` · ${v.language}` : ""}${v.gender ? ` · ${v.gender}` : ""}`])], $("p-liveVoice").value);
    $("liveMsg").textContent = `${r.avatars.length} avatars, ${r.voices.length} voices${r.sandbox ? " (sandbox: only the test avatar works)" : ""}. Choose one that matches the character.`;
  } catch (e) { $("liveMsg").textContent = e.message; }
  finally { b.disabled = false; }
});

// ---------- rubric

function addCritRow(c = { id: "", name: "", description: "", max: 4 }) {
  const row = el("div", { class: "rubric-row" },
    el("input", { type: "text", value: c.name, "data-k": "name", "aria-label": "Criterion name" }),
    el("textarea", { "data-k": "description", "aria-label": "Descriptor", style: "min-height:44px" }, c.description || ""),
    el("input", { type: "number", value: c.max, min: "0.5", step: "0.5", "data-k": "max", "aria-label": "Points", oninput: updateRubricTotal }),
    el("button", { class: "small danger", title: "Remove", onclick: () => { row.remove(); updateRubricTotal(); } }, "✕"),
  );
  row.dataset.id = c.id || "";
  $("rubricRows").append(row);
}
$("addCrit").addEventListener("click", () => { addCritRow(); updateRubricTotal(); });
function updateRubricTotal() {
  const t = [...$("rubricRows").children].reduce((n, r) => n + (Number(r.querySelector('[data-k="max"]').value) || 0), 0);
  $("rubricTotal").textContent = `Total: ${t} points`;
  if (S.current?.evaluated) {
    $("rubricWarn").textContent = `${S.current.evaluated} conversation(s) already have AI scores. If you change the rubric, run the AI evaluation again on them (in each conversation).`;
    $("rubricWarn").classList.remove("hidden");
  }
}
$("f-speechRate").addEventListener("input", () => { $("rateOut").textContent = $("f-speechRate").value; });

function readForm() {
  const a = {};
  for (const f of FIELDS) a[f] = $(`f-${f}`).value;
  for (const f of CHECKS) a[f] = $(`f-${f}`).checked;
  for (const f of ["speechRate", "minTurns", "maxTurns", "timeLimitMin"]) a[f] = Number(a[f]);
  a.turnTaking = $("f-turnTaking").value;
  a.pauseSec = $("f-pauseSec").value === "" ? undefined : Number($("f-pauseSec").value);
  a.goals = $("f-goals").value.split("\n").map((s) => s.trim()).filter(Boolean);
  a.persona = readPersona();
  a.props = readProps();
  a.focus = { grammar: [...grammarSel], functions: [...functionsSel], vocabulary: $("focus-vocabulary").value.trim(), intensity: $("focus-intensity").value };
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
  if (a.minTurns > a.maxTurns) return note("saveMsg", "The minimum number of turns is higher than the maximum.", "bad");
  if (!a.rubric.length) return note("saveMsg", "Add at least one criterion.", "bad");
  if (a.avatarMode === "photoreal" && !a.persona.liveAvatarId && !S.features.liveavatarSandbox) {
    return note("saveMsg", "Choose a LiveAvatar avatar (section 3), or switch to the illustrated character.", "bad");
  }
  try {
    const r = await api(`/api/teacher/activities/${S.current.code}`, { method: "PUT", body: JSON.stringify({ activity: a }) });
    S.current.data = r.activity;
    fillForm(r.activity);
    renderHeader();
    note("saveMsg", "Saved ✓", "ok");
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
  if (!confirm(`Permanently delete “${S.current.data.title}” and all its conversations?`)) return;
  await api(`/api/teacher/activities/${S.current.code}`, { method: "DELETE" });
  S.current = null;
  showMain("empty");
  loadActivities();
});

// ---------------------------------------------------------------- sessions list

const STATUS = { active: "in progress", finished: "finished, not assessed", evaluating: "being assessed", evaluated: "assessed by the AI" };
async function loadSessions() {
  const r = await api(`/api/teacher/activities/${S.current.code}/sessions`);
  const t = $("sessTable");
  t.replaceChildren(el("tr", {}, ...["Student", "Date", "Turns", "Status", "AI suggestion", "Final grade"].map((h) => el("th", {}, h))));
  for (const s of r.sessions) {
    t.append(el("tr", { class: "clickable", onclick: () => openSession(s.id), tabindex: "0", onkeydown: (e) => { if (e.key === "Enter") openSession(s.id); } },
      el("td", {}, el("strong", {}, s.student_name), s.student_id ? el("small", { class: "muted" }, ` ${s.student_id}`) : null,
        s.attempts > 1 ? el("span", { class: "pill warn", title: "Several conversations with this student number" }, ` ${s.attempts} attempts`) : null),
      el("td", {}, fmtDate(s.started_at)),
      el("td", {}, String(s.turns)),
      el("td", {}, STATUS[s.status] || s.status),
      el("td", { class: "score" }, s.ai_total !== null && s.ai_total !== undefined ? `${s.ai_total}/${s.ai_max}` : "—"),
      el("td", { class: "score" }, s.final_grade !== null && s.final_grade !== undefined ? String(s.final_grade) : el("span", { class: "muted" }, s.turns > 0 && s.status !== "active" ? "to grade" : "")),
    ));
  }
  $("sessCount").textContent = `${r.sessions.length} conversation(s)`;
  if (!r.sessions.length) t.append(el("tr", {}, el("td", { colspan: "6", class: "muted" }, "No conversations yet. Share the link or the code with your students.")));
}
$("refreshSessions").addEventListener("click", loadSessions);
$("exportCsv").addEventListener("click", async (e) => {
  e.preventDefault();
  const res = await api(`/api/teacher/activities/${S.current.code}/export.csv`, { raw: true });
  const url = URL.createObjectURL(await res.blob());
  el("a", { href: url, download: `speaking-${S.current.code}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

// ---------------------------------------------------------------- one session

async function openSession(id) {
  const r = await api(`/api/teacher/sessions/${id}`);
  S.session = r;
  showMain("sessView");
  window.scrollTo(0, 0);
  renderSession();
}
$("backBtn").addEventListener("click", () => {
  showMain("actView");
  loadSessions();
  loadActivities();
});

const ACHIEVED = { yes: "✓ Done", partly: "◐ Partly", no: "✗ Not done" };

function renderSession() {
  const { session: s, audio, rubric, activity } = S.session;
  $("svTitle").textContent = `${s.student_name}${s.student_id ? ` (${s.student_id})` : ""}`;
  const mins = s.finished_at ? ((new Date(s.finished_at) - new Date(s.started_at)) / 60000).toFixed(1) : null;
  $("svMeta").textContent = `${fmtDate(s.started_at)} · ${s.turns} turns${mins ? ` · ${mins} min` : ""} · ${STATUS[s.status] || s.status}`;

  // transcript
  const audioTurns = new Set(audio.map((a) => a.turn));
  const box = $("svTranscript");
  box.replaceChildren();
  let turn = 0;
  for (const m of s.transcript) {
    if (m.role === "ai") box.append(el("div", { class: "bubble ai" }, el("span", { class: "who" }, `Partner${m.expression && m.expression !== "neutral" ? ` · ${m.expression}` : ""}`), m.text, recLink(m)));
    else if (m.role === "help") box.append(el("div", { class: "bubble help" }, el("span", { class: "who" }, m.kind === "hint" ? "Help requested (hint)" : "Help requested (translation)"), m.text));
    else if (m.role === "event") box.append(el("div", { class: "event-line muted" }, el("small", {}, `↺ ${m.text.replace(/^student /, "Student ")}`)));
    else if (m.role === "student") {
      if (m.refused) continue;
      turn++;
      const low = typeof m.confidence === "number" && m.confidence > 0 && m.confidence < 0.7;
      const meta = [];
      if (m.typed) meta.push("typed");
      if (typeof m.confidence === "number" && m.confidence > 0) meta.push(`confidence ${Math.round(m.confidence * 100)}%`);
      if (activity?.recordAudio && !m.typed && !audioTurns.has(turn)) meta.push("no recording");
      const b = el("div", { class: "bubble me" },
        el("span", { class: "who" }, `Student · ${turn}${meta.length ? ` · ${meta.join(" · ")}` : ""}`),
        el("span", { class: low ? "lowconf" : "" }, m.text || "(nothing heard)"), recLink(m));
      if (m.alternatives?.length) b.append(el("br"), el("small", { class: "muted" }, `other possible transcriptions: ${m.alternatives.join(" / ")}`));
      if (audioTurns.has(turn)) {
        const t = turn;
        b.append(el("br"), el("button", { class: "small", onclick: (e) => playAudio(s.id, t, e.currentTarget) }, "▶ Listen"));
      }
      box.append(b);
    }
  }

  renderRecording();

  // grading grid: AI scores come from the evaluation itself (the rubric may have changed since)
  const ev = s.ai_evaluation;
  const ts = s.teacher_scores || {};
  $("svEvalMeta").textContent = ev
    ? `AI suggestion: ${ev.total}/${ev.max} · reliability ${ev.reliability || "?"}${ev.reliability_reason ? ` (${ev.reliability_reason})` : ""}`
    : "No AI evaluation yet.";
  const grid = $("svGrid");
  grid.replaceChildren(el("tr", {}, el("th", {}, "Criterion"), el("th", {}, "AI"), el("th", {}, "Your score")));
  for (const c of rubric) {
    const ai = ev?.criteria?.find((x) => x.id === c.id);
    const input = el("input", {
      type: "number", min: "0", max: String(c.max), step: "0.5", value: ts[c.id] ?? "",
      placeholder: ai ? String(ai.score) : "", "data-id": c.id, "data-ai": ai ? String(ai.score) : "", style: "width:90px", oninput: sumScores, "aria-label": c.name,
    });
    grid.append(el("tr", {},
      el("td", {}, el("strong", {}, c.name), ai?.justification ? el("div", { class: "muted" }, el("small", {}, ai.justification)) : null,
        ai?.evidence?.length ? el("div", {}, el("small", { class: "muted" }, "“" + ai.evidence.join("” · “") + "”")) : null),
      el("td", { class: "score" }, ai ? `${ai.score}/${ai.max}` : "—"),
      el("td", {}, input, el("small", { class: "muted" }, ` /${c.max}`)),
    ));
  }
  const orphan = Object.keys(ts).filter((id) => !rubric.some((c) => c.id === id));
  if (orphan.length) grid.append(el("tr", {}, el("td", { colspan: "3", class: "muted" }, el("small", {}, `Earlier scores for criteria no longer in the rubric: ${orphan.map((id) => `${id} = ${ts[id]}`).join(", ")}`))));
  grid.append(el("tr", {}, el("td", {}, el("strong", {}, "Sum")), el("td", { class: "score" }, ev ? `${ev.total}/${ev.max}` : ""), el("td", { class: "score", id: "svSum" })));
  sumScores();
  $("svFinal").value = s.final_grade ?? "";
  $("svComment").value = s.teacher_comment ?? "";
  note("svSaveMsg", "");

  // focus report
  const f = $("svFocus");
  f.replaceChildren(el("h2", {}, "Focus report"));
  if (!ev || (!ev.focus_grammar?.length && !ev.focus_functions?.length)) {
    f.append(el("p", { class: "muted" }, ev ? "This activity has no grammar or communication focus." : "Available after the AI evaluation."));
  } else {
    if (ev.focus_functions?.length) {
      f.append(el("h3", {}, "Communication"), el("ul", { class: "tight focus-list" }, ...ev.focus_functions.map((x) =>
        el("li", {}, el("span", { class: `ach ${x.achieved}` }, ACHIEVED[x.achieved] || x.achieved), " ", el("strong", {}, x.label), x.evidence ? ` — ${x.evidence}` : ""))));
    }
    for (const g of ev.focus_grammar || []) {
      const block = el("div", { class: "focus-g" },
        el("h3", {}, `${g.label} `, el("span", { class: "muted" }, g.attempts ? `${g.correct}/${g.attempts} correct` : "no attempts")),
        g.comment ? el("p", {}, g.comment) : null);
      if (g.examples?.length) block.append(el("ul", { class: "tight" }, ...g.examples.map((x) =>
        el("li", { lang: "fr" }, x.ok ? "✓ " : "✗ ", el("em", {}, x.quote), !x.ok && x.correction ? el("span", {}, " → ", el("strong", {}, x.correction)) : null))));
      f.append(block);
    }
  }
  if (ev?.intercultural_notes) f.append(el("h3", {}, "Politeness & culture"), el("p", {}, ev.intercultural_notes));

  // details
  const d = $("svDetails");
  d.replaceChildren(el("h2", {}, "AI evaluation details"));
  if (!ev) { d.append(el("p", { class: "muted" }, "Run the AI evaluation with the button above.")); return; }
  if (ev.comment_teacher) d.append(el("h3", {}, "For the teacher"), el("p", {}, ev.comment_teacher));
  if (ev.pronunciation_notes) d.append(el("h3", {}, "Pronunciation (indications)"), el("p", {}, ev.pronunciation_notes));
  if (ev.strengths?.length) d.append(el("h3", {}, "Strengths"), el("ul", { class: "tight" }, ...ev.strengths.map((x) => el("li", {}, x))));
  if (ev.improvements?.length) d.append(el("h3", {}, "To work on"), el("ul", { class: "tight" }, ...ev.improvements.map((x) => el("li", {}, x))));
  if (ev.errors?.length) {
    const t = el("table", {}, el("tr", {}, el("th", {}, "Said"), el("th", {}, "Correction"), el("th", {}, "Explanation")));
    for (const e of ev.errors) t.append(el("tr", {}, el("td", { lang: "fr" }, e.quote), el("td", { lang: "fr" }, el("strong", {}, e.correction)), el("td", {}, e.explanation)));
    d.append(el("h3", {}, "Errors noted"), t);
  }
  if (ev.comment_student) d.append(el("h3", {}, "Comment shown to the student"), el("p", {}, ev.comment_student));
  d.append(el("p", { class: "muted" }, el("small", {}, `Generated ${fmtDate(ev.generated_at)} · ${ev.model}`)));
}

function sumScores() {
  let sum = 0, max = 0;
  for (const i of $("svGrid").querySelectorAll("input")) { sum += Number(i.value) || 0; max += Number(i.max) || 0; }
  const cell = $("svSum");
  if (cell) cell.textContent = `${sum}/${max}`;
  return sum;
}
$("svUseSum").addEventListener("click", () => { $("svFinal").value = sumScores(); });
$("svUseAi").addEventListener("click", () => {
  for (const i of $("svGrid").querySelectorAll("input")) if (i.dataset.ai !== "") i.value = i.dataset.ai;
  sumScores();
});

// ---------------------------------------------------------------- whole-conversation recording

const REC = { url: "", audio: null, ready: null, sid: "" };
const fmtClock = (ms) => {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
function stopRecPlayer() {
  try { REC.audio?.pause(); } catch { /* ignore */ }
  if (REC.url) URL.revokeObjectURL(REC.url);
  Object.assign(REC, { url: "", audio: null, ready: null, sid: "" });
}
$("backBtn").addEventListener("click", stopRecPlayer);

// "▶ 2:31" next to a transcript line that has a position in the recording.
function recLink(m) {
  if (typeof m.recStart !== "number" || !S.session?.recording) return null;
  return el("button", { class: "small reclink", type: "button", style: "margin-left:.4em;padding:1px 7px;font-size:.8em", title: "Play the recording from here", onclick: () => seekRecording(m.recStart) }, `▶ ${fmtClock(m.recStart)}`);
}

async function seekRecording(ms) {
  if (!REC.ready) return;
  const a = await REC.ready;
  if (!a) return;
  const d = Number.isFinite(a.duration) ? a.duration : Infinity;
  a.currentTime = Math.min(Math.max(0, ms / 1000 - 0.3), Math.max(0, d - 0.2));
  a.play().catch(() => {});
  $("svRecording").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// MediaRecorder WebM files have no duration in their header, so Chrome cannot seek them: jumping far past the end
// makes it scan the file and report the real duration, after which seeking works.
function fixDuration(a) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      a.removeEventListener("durationchange", onDur);
      clearTimeout(timer);
      try { a.currentTime = 0; } catch { /* ignore */ }
      resolve(a);
    };
    const onDur = () => { if (Number.isFinite(a.duration) && a.duration > 0) finish(); };
    const timer = setTimeout(finish, 15000);
    const go = () => {
      if (Number.isFinite(a.duration) && a.duration > 0) return finish();
      a.addEventListener("durationchange", onDur);
      try { a.currentTime = 1e101; } catch { finish(); }
    };
    if (a.readyState >= 1) go(); else a.addEventListener("loadedmetadata", go, { once: true });
    a.addEventListener("error", finish, { once: true });
  });
}

function renderRecording() {
  const { session: s, recording: rec, activity } = S.session;
  const card = $("svRecording"), body = $("svRecBody");
  if (REC.sid !== s.id) stopRecPlayer();
  card.classList.toggle("hidden", !rec && !activity?.recordConversation);
  if (!rec) {
    body.replaceChildren(el("p", { class: "muted" }, s.status === "active"
      ? "No recording yet (the conversation may still be in progress)."
      : "No recording was made for this conversation (phone or browser that cannot record, microphone refused, or recording was turned on later)."));
    return;
  }
  const info = [`${(rec.bytes / 1e6).toFixed(1)} MB`];
  if (rec.durationMs) info.unshift(fmtClock(rec.durationMs));
  if (rec.resumed) info.push("stops where the student reloaded the page (the rest was not recorded)");
  else if (!rec.finalized) info.push(s.status === "active" ? "still recording" : "the end may be missing (the page was closed)");
  if (rec.missingStart) info.push("the start of the recording never arrived (network problem), so it may not play; try the download in VLC");
  else if (rec.missingChunks) info.push(`${rec.missingChunks} part${rec.missingChunks > 1 ? "s" : ""} missing (network problem): there may be gaps`);
  const status = el("p", { class: "muted" }, el("small", {}, info.join(" · ")));
  const dl = el("button", { class: "small", type: "button" }, "Download");
  const holder = el("div", {}, el("p", { class: "muted" }, "Loading the recording…"));
  body.replaceChildren(holder, el("div", { class: "row" }, dl, status));
  if (rec.partnerAudio !== "mixed") {
    body.append(el("p", { class: "muted" }, el("small", {}, "The partner's voice (browser voice) is not in this recording: students wear headphones and the microphone filters out the speakers, so you mostly hear the student. Read the partner's lines in the transcript; the ▶ links jump to where they were said. To record both voices, use the ElevenLabs voice or the photoreal avatar.")));
  }
  if (REC.sid === s.id && REC.audio) { holder.replaceChildren(REC.audio); return; }
  REC.sid = s.id;
  let fileName = "recording.webm";
  REC.ready = (async () => {
    try {
      const res = await api(`/api/teacher/sessions/${s.id}/recording?download=1`, { raw: true });
      fileName = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] || fileName;
      const blob = await res.blob();
      if (REC.sid !== s.id) return null;
      REC.url = URL.createObjectURL(blob);
      const a = el("audio", { controls: "", preload: "auto", style: "width:100%" });
      a.src = REC.url;
      REC.audio = a;
      holder.replaceChildren(el("p", { class: "muted" }, "Preparing the player…"));
      await fixDuration(a);
      if (REC.sid !== s.id) return null;
      holder.replaceChildren(a);
      return a;
    } catch (e) {
      holder.replaceChildren(el("p", { class: "notice bad" }, `Could not load the recording: ${e.message}`));
      return null;
    }
  })();
  dl.addEventListener("click", async () => {
    await REC.ready;
    if (!REC.url) return;
    el("a", { href: REC.url, download: fileName }).click();
  });
}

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
  const fg = $("svFinal").value;
  try {
    await api(`/api/teacher/sessions/${S.session.session.id}/grade`, {
      method: "PUT", body: JSON.stringify({ scores, finalGrade: fg === "" ? null : Number(fg), comment: $("svComment").value }),
    });
    note("svSaveMsg", fg === "" ? "Saved ✓ (no final grade yet)" : "Grade saved ✓", "ok");
  } catch (e) { note("svSaveMsg", e.message, "bad"); }
});
$("svReeval").addEventListener("click", async () => {
  const s = S.session.session;
  if (s.status === "active" && !confirm("This student may still be talking. Assess the conversation now anyway?")) return;
  const b = $("svReeval");
  b.disabled = true; b.textContent = "Assessing… (up to 2 minutes)";
  try {
    await api(`/api/teacher/sessions/${s.id}/evaluate`, { method: "POST", body: "{}" });
    await openSession(s.id);
  } catch (e) { note("svSaveMsg", e.message, "bad"); }
  finally { b.disabled = false; b.textContent = "Run the AI evaluation again"; }
});
$("svDelete").addEventListener("click", async () => {
  if (!confirm("Delete this conversation (transcript, recordings and grades)?")) return;
  await api(`/api/teacher/sessions/${S.session.session.id}`, { method: "DELETE" });
  $("backBtn").click();
});

// ---------------------------------------------------------------- usage & data

$("usageBtn").addEventListener("click", async () => {
  showMain("usageView");
  const r = await api("/api/teacher/usage");
  const t = $("usageTable");
  t.replaceChildren(el("tr", {}, ...["Day (UTC)", "Conversations", "AI requests", "Voice characters", "Video avatar sessions"].map((h) => el("th", {}, h))));
  for (const u of r.usage) t.append(el("tr", {}, el("td", {}, u.day), el("td", {}, String(u.sessions)), el("td", {}, String(u.ai_calls)), el("td", {}, String(u.tts_chars ?? 0)), el("td", {}, String(u.avatar_sessions ?? 0))));
  if (!r.usage.length) t.append(el("tr", {}, el("td", { colspan: "5", class: "muted" }, "No usage yet.")));
  const rc = r.storage.recordings || { sessions: 0, bytes: 0, backend: "d1" };
  $("storageInfo").textContent = `Answer recordings stored: ${r.storage.clips} (${(r.storage.bytes / 1e6).toFixed(1)} MB). `
    + `Whole-conversation recordings: ${rc.sessions} (${(rc.bytes / 1e6).toFixed(1)} MB, stored in ${rc.backend === "r2" ? "R2" : "the D1 database"}). `
    + `Conversations and recordings older than ${r.retentionDays} days are deleted automatically every night.`;
  $("cleanDays").value = r.retentionDays;
});
$("usageBack").addEventListener("click", () => showMain(S.current ? "actView" : "empty"));
async function cleanup(audioOnly) {
  const days = Number($("cleanDays").value);
  if (!days || !confirm(`Delete ${audioOnly ? "all recordings" : "all conversations and recordings"} older than ${days} days, in every activity?`)) return;
  try {
    const r = await api("/api/teacher/cleanup", { method: "POST", body: JSON.stringify({ days, audioOnly }) });
    note("cleanMsg", `Deleted ${r.sessionsDeleted} conversation(s), ${r.clipsDeleted} answer recording(s) and ${r.recordingsDeleted ?? 0} whole-conversation recording(s).`, "ok");
  } catch (e) { note("cleanMsg", e.message, "bad"); }
}
$("cleanAudio").addEventListener("click", () => cleanup(true));
$("cleanAll").addEventListener("click", () => cleanup(false));
