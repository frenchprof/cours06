import { support, browserInfo, Speaker, Listener, unlockAudio, frenchVoices, getMic } from "/speech.js";

const $ = (id) => document.getElementById(id);
const show = (id) => {
  for (const s of ["join", "brief", "convo", "done"]) $(s).classList.toggle("hidden", s !== id);
  window.scrollTo(0, 0);
};
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k !== null && k !== undefined) e.append(k);
  return e;
}
function setError(id, msg) {
  const box = $(id);
  box.textContent = msg || "";
  box.classList.toggle("hidden", !msg);
}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...opts,
      headers: { "content-type": "application/json", ...(opts.headers || {}) },
    });
  } catch {
    throw Object.assign(new Error("Pas de connexion Internet. Vérifiez votre réseau et réessayez."), { code: "offline" });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Erreur ${res.status}`), { code: data.code, status: res.status });
  return data;
}

const STORE = "oralfle.session";
const st = {
  activity: null,
  code: "",
  sessionId: null,
  transcript: [],   // {role: 'ai'|'student'|'help', text}
  turns: 0,
  startMs: 0,
  busy: false,
  ended: false,
  pending: null,    // last student turn that failed to send
  listening: false,
  timer: null,
  forceText: false, // show AI text because no French voice is available
};
const speaker = new Speaker();
const listener = new Listener({
  onInterim: (t) => { $("interim").textContent = t || "…"; },
  onError: (code) => {
    st.listening = false;
    updateMic();
    const msg = {
      "not-allowed": "Le micro est bloqué. Autorisez l'accès au micro dans votre navigateur (icône à gauche de l'adresse), puis réessayez.",
      "service-not-allowed": "La reconnaissance vocale est désactivée sur cet appareil. Sur iPhone/iPad : Réglages › Général › Clavier › activer la Dictée, et Réglages › Siri.",
      "audio-capture": "Aucun micro détecté. Branchez un micro ou des écouteurs avec micro.",
      "network": "La reconnaissance vocale a besoin d'Internet. Vérifiez votre connexion.",
      "language-not-supported": "Le français n'est pas disponible pour la reconnaissance vocale sur ce navigateur.",
    }[code] || "Problème avec la reconnaissance vocale. Réessayez.";
    if ($("convo").classList.contains("hidden")) $("micTestOut").textContent = msg;
    else setError("convoError", msg);
  },
});

// ---------------------------------------------------------------- join

const params = new URLSearchParams(location.search);
$("code").value = (params.get("a") || localStorage.getItem("oralfle.code") || "").toUpperCase();
$("name").value = localStorage.getItem("oralfle.name") || "";
$("sid").value = localStorage.getItem("oralfle.sid") || "";

$("joinBtn").addEventListener("click", join);
for (const id of ["code", "name", "sid"]) $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") join(); });

async function join() {
  setError("joinError", "");
  const code = $("code").value.trim().toUpperCase();
  const name = $("name").value.trim();
  if (!code) return setError("joinError", "Entrez le code de l'activité.");
  if (!name) return setError("joinError", "Entrez votre nom.");
  $("joinBtn").disabled = true;
  try {
    const a = await api(`/api/activity/${encodeURIComponent(code)}`);
    localStorage.setItem("oralfle.code", code);
    localStorage.setItem("oralfle.name", name);
    localStorage.setItem("oralfle.sid", $("sid").value.trim());
    st.code = code;
    st.activity = a;
    renderBrief(a);
    show("brief");
  } catch (e) {
    setError("joinError", e.message);
  } finally {
    $("joinBtn").disabled = false;
  }
}

// ---------------------------------------------------------------- brief

const LEVEL_TXT = { A1: "A1 — débutant", A2: "A2 — élémentaire", B1: "B1 — intermédiaire", B2: "B2 — avancé", C1: "C1 — autonome" };

async function renderBrief(a) {
  $("topActivity").textContent = a.title;
  $("bLevel").textContent = LEVEL_TXT[a.level] || a.level;
  $("bFormat").textContent = a.formatLabel || "";
  $("bTitle").textContent = a.title;
  $("bInstr").textContent = a.studentInstructions || "";
  $("bInstrEn").textContent = a.studentInstructionsEn || "";
  $("bInstrEnWrap").classList.toggle("hidden", !a.studentInstructionsEn);
  $("bStudentRole").textContent = a.studentRole || "vous-même";
  $("bAiRole").textContent = a.aiRole || "";
  $("bRolesWrap").classList.toggle("hidden", !a.aiRole);
  const goals = $("bGoals"); goals.replaceChildren(...(a.goals || []).map((g) => el("li", {}, g)));
  $("bGoalsWrap").classList.toggle("hidden", !(a.goals || []).length);
  $("bLimits").textContent = `Durée : ${a.timeLimitMin} min maximum · au moins ${a.minTurns} prises de parole, au plus ${a.maxTurns}.`;
  $("bRubric").replaceChildren(...a.rubric.map((c) => el("li", {}, el("strong", {}, `${c.name} (/${c.max}) `), c.description || "")));
  $("bAudioNote").textContent = a.recordAudio ? " ainsi que l'enregistrement audio de vos réponses" : "";

  // Browser checks
  const b = browserInfo();
  const warn = [];
  if (!support.recognition) {
    warn.push(b.firefox
      ? "Firefox ne permet pas la reconnaissance vocale. Utilisez Chrome, Edge ou Safari."
      : "Ce navigateur ne permet pas la reconnaissance vocale. Utilisez Chrome, Edge ou Safari (à jour).");
    if (a.allowTyping) warn.push("Vous pourrez quand même répondre en tapant au clavier, mais l'activité est prévue à l'oral.");
  }
  if (b.ios && !b.safari && support.recognition === false) warn.push("Sur iPhone/iPad, utilisez Safari.");
  const voices = await frenchVoices();
  if (!support.synthesis || !voices.length) {
    st.forceText = true;
    warn.push("Aucune voix française n'est installée sur cet appareil : les réponses de l'IA s'afficheront en texte. (Windows : Paramètres › Heure et langue › Voix ; macOS/iOS : Réglages › Accessibilité › Contenu énoncé › Voix.)");
  }
  $("browserWarn").replaceChildren(...warn.map((w) => el("p", {}, w)));
  $("browserWarn").classList.toggle("hidden", !warn.length);
  $("testMic").disabled = !support.recognition;

  const sel = $("voiceSel");
  sel.replaceChildren(...voices.map((v) => el("option", { value: v.name }, `${v.name} (${v.lang})`)));
  const saved = localStorage.getItem("oralfle.voice");
  if (saved && voices.some((v) => v.name === saved)) sel.value = saved;
  sel.parentElement.classList.toggle("hidden", voices.length < 2);
  await speaker.init(sel.value);
  updateStart();
}

$("voiceSel").addEventListener("change", async () => {
  localStorage.setItem("oralfle.voice", $("voiceSel").value);
  await speaker.init($("voiceSel").value);
  speaker.speak("Bonjour ! Voici ma voix.", st.activity.speechRate);
});

$("testSpeaker").addEventListener("click", () => {
  unlockAudio();
  speaker.speak("Bonjour ! Si vous m'entendez bien, tout fonctionne.", st.activity?.speechRate || 1);
});

let micTest = null;
$("testMic").addEventListener("click", async () => {
  const out = $("micTestOut");
  if (micTest) {
    clearTimeout(micTest);
    micTest = null;
    const r = await listener.stop();
    $("testMic").textContent = "🎙 Tester le micro";
    out.textContent = r && r.text
      ? `✓ Entendu : « ${r.text} »`
      : "Rien n'a été entendu. Vérifiez que le bon micro est choisi et parlez plus près.";
    return;
  }
  speaker.stop();
  out.textContent = "Dites : « Bonjour, je m'appelle… » puis appuyez sur Arrêter.";
  $("testMic").textContent = "⏹ Arrêter";
  try {
    if (st.activity.recordAudio) await getMic(); // ask permission once, up front
    await listener.start();
    micTest = setTimeout(() => $("testMic").click(), 8000);
  } catch (e) {
    $("testMic").textContent = "🎙 Tester le micro";
    out.textContent = e?.name === "NotAllowedError"
      ? "Le micro est bloqué : autorisez-le dans les réglages du navigateur."
      : "Impossible de démarrer le micro.";
  }
});

function canSpeak() { return support.recognition; }
function updateStart() {
  const ok = $("consent").checked && (canSpeak() || st.activity?.allowTyping);
  $("startBtn").disabled = !ok;
}
$("consent").addEventListener("change", updateStart);

$("startBtn").addEventListener("click", async () => {
  setError("startError", "");
  unlockAudio();
  if (micTest) { clearTimeout(micTest); micTest = null; await listener.stop({ discard: true }); }
  $("startBtn").disabled = true;
  try {
    const b = browserInfo();
    const r = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        code: st.code, name: $("name").value.trim(), studentId: $("sid").value.trim(),
        clientInfo: `${navigator.userAgent.slice(0, 200)} | rec:${support.recognition} tts:${support.synthesis} mobile:${b.mobile}`,
      }),
    });
    st.sessionId = r.sessionId;
    st.activity = r.activity;
    st.transcript = [{ role: "ai", text: r.opening }];
    st.turns = 0;
    st.ended = false;
    st.startMs = Date.now();
    localStorage.setItem(STORE, JSON.stringify({ id: r.sessionId }));
    enterConversation();
    say(r.opening);
  } catch (e) {
    setError("startError", e.message);
    $("startBtn").disabled = false;
  }
});

// ---------------------------------------------------------------- conversation

function enterConversation() {
  const a = st.activity;
  $("cTitle").textContent = a.title;
  $("cRole").textContent = a.aiRole ? `L'IA : ${a.aiRole}` : "";
  $("transcript").replaceChildren();
  for (const m of st.transcript) addBubble(m.role, m.text);
  $("translateBtn").classList.toggle("hidden", !a.allowEnglishHelp);
  $("hintBtn").classList.toggle("hidden", !a.allowEnglishHelp);
  const typing = a.allowTyping;
  $("typeWrap").classList.toggle("hidden", !typing);
  $("micBtn").parentElement.classList.toggle("hidden", !canSpeak());
  $("repeatBtn").disabled = !support.synthesis || st.forceText;
  $("slowerBtn").disabled = !support.synthesis || st.forceText;
  show("convo");
  clearInterval(st.timer);
  st.timer = setInterval(tick, 1000);
  tick();
  updateMic();
}

function tick() {
  const a = st.activity;
  const sec = Math.floor((Date.now() - st.startMs) / 1000);
  const mm = Math.floor(sec / 60), ss = String(sec % 60).padStart(2, "0");
  $("cTimer").textContent = `${mm}:${ss} / ${a.timeLimitMin}:00`;
  $("cTurns").textContent = `${st.turns}/${a.maxTurns} échanges`;
  if (sec > a.timeLimitMin * 60 + 4 * 60 && !st.ended && !st.busy) finish(); // hard stop
}

function aiTextMode() {
  if (st.forceText) return "always";
  return st.activity.showAiText;
}

function addBubble(role, text) {
  const box = $("transcript");
  const who = { ai: "Partenaire IA", student: "Moi", help: "Aide" }[role];
  const cls = role === "student" ? "me" : role;
  const t = el("span", { class: "text" }, text);
  const b = el("div", { class: `bubble ${cls}` }, el("span", { class: "who" }, who), t);
  if (role === "ai") {
    const mode = aiTextMode();
    if (mode !== "always") {
      b.classList.add("masked");
      t.setAttribute("aria-hidden", "true");
      if (mode === "on_request") {
        b.append(el("br"), el("button", {
          class: "reveal small",
          onclick: (e) => { b.classList.remove("masked"); t.removeAttribute("aria-hidden"); e.target.remove(); },
        }, "Afficher le texte"));
      }
    }
  }
  box.append(b);
  box.scrollTop = box.scrollHeight;
}

function setStatus(s) { $("status").textContent = s; }

function updateMic() {
  const btn = $("micBtn");
  btn.classList.toggle("listening", st.listening);
  btn.disabled = st.busy || st.ended;
  btn.setAttribute("aria-label", st.listening ? "Envoyer ma réponse" : "Parler");
  $("cancelBtn").classList.toggle("hidden", !st.listening);
  $("typeSend").disabled = st.busy || st.ended || st.listening;
  for (const id of ["repeatBtn", "slowerBtn", "translateBtn", "hintBtn"]) {
    if (!$(id).classList.contains("hidden")) $(id).disabled = st.busy || st.listening || (id.includes("peat") || id.includes("lower") ? (!support.synthesis || st.forceText) : false);
  }
  if (st.ended) setStatus("Conversation terminée.");
  else if (st.listening) setStatus("Je vous écoute… Appuyez de nouveau pour envoyer.");
  else if (st.busy) setStatus("Le partenaire réfléchit…");
  else if (speaker.speaking) setStatus("Le partenaire parle… (appuyez sur le micro pour l'interrompre)");
  else setStatus(canSpeak() ? "À vous ! Appuyez sur le micro pour parler." : "À vous ! Écrivez votre réponse.");
}

async function say(text, rate) {
  if (st.forceText) { updateMic(); return; }
  const p = speaker.speak(text, rate || st.activity.speechRate);
  updateMic();
  await p;
  updateMic();
}

$("micBtn").addEventListener("click", toggleMic);
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || $("convo").classList.contains("hidden")) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return;
  e.preventDefault();
  if (!e.repeat) toggleMic();
});

async function toggleMic() {
  if (st.busy || st.ended) return;
  setError("convoError", "");
  if (!st.listening) {
    speaker.stop();
    $("interim").textContent = "…";
    st.listening = true;
    updateMic();
    try {
      await listener.start({ record: st.activity.recordAudio });
    } catch {
      st.listening = false;
      setError("convoError", "Impossible de démarrer la reconnaissance vocale.");
    }
    updateMic();
    return;
  }
  st.listening = false;
  st.busy = true;
  updateMic();
  setStatus("Transcription…");
  const r = await listener.stop();
  st.busy = false;
  $("interim").textContent = "";
  if (!r || !r.text) {
    updateMic();
    setStatus("Je n'ai rien entendu. Appuyez sur le micro et parlez un peu plus fort.");
    return;
  }
  await sendTurn({ text: r.text, confidence: r.confidence, alternatives: r.alternatives, audio: r.audio, typed: false });
}

$("cancelBtn").addEventListener("click", async () => {
  st.listening = false;
  await listener.stop({ discard: true });
  $("interim").textContent = "";
  updateMic();
});

$("typeSend").addEventListener("click", sendTyped);
$("typeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") sendTyped(); });
function sendTyped() {
  const t = $("typeInput").value.trim();
  if (!t || st.busy || st.ended) return;
  $("typeInput").value = "";
  sendTurn({ text: t, typed: true });
}

async function sendTurn(turn, retry = false) {
  st.busy = true;
  if (!retry) {
    addBubble("student", turn.text);
    st.transcript.push({ role: "student", text: turn.text });
  }
  updateMic();
  const turnNo = st.turns + 1;
  if (turn.audio && !retry) uploadAudio(turn.audio, turnNo);
  try {
    const r = await api(`/api/sessions/${st.sessionId}/turn`, {
      method: "POST",
      body: JSON.stringify({ text: turn.text, confidence: turn.confidence ?? undefined, alternatives: turn.alternatives, typed: turn.typed, retry }),
    });
    st.pending = null;
    st.turns = r.turn;
    st.busy = false;
    st.transcript.push({ role: "ai", text: r.reply });
    addBubble("ai", r.reply);
    tick();
    if (r.ended) {
      st.ended = true;
      updateMic();
      await say(r.reply);
      finish();
    } else {
      say(r.reply);
    }
  } catch (e) {
    st.busy = false;
    updateMic();
    if (e.code === "ended" || e.code === "time_up") { st.ended = true; finish(); return; }
    st.pending = turn;
    const box = $("convoError");
    box.replaceChildren(el("span", {}, e.message + " "), el("button", {
      class: "small", onclick: () => { setError("convoError", ""); sendTurn(st.pending, true); },
    }, "Réessayer"));
    box.classList.remove("hidden");
  }
}

const uploads = new Set();
function uploadAudio(blob, turn) {
  const p = doUpload(blob, turn).finally(() => uploads.delete(p));
  uploads.add(p);
}
async function doUpload(blob, turn) {
  try {
    await fetch(`/api/sessions/${st.sessionId}/audio?turn=${turn}`, {
      method: "POST", headers: { "content-type": blob.type || "audio/webm" }, body: blob,
    });
  } catch { /* the transcript is what matters; audio is a bonus */ }
}

$("repeatBtn").addEventListener("click", () => {
  const last = [...st.transcript].reverse().find((m) => m.role === "ai");
  if (last) say(last.text);
});
$("slowerBtn").addEventListener("click", () => {
  const last = [...st.transcript].reverse().find((m) => m.role === "ai");
  if (last) say(last.text, Math.max(0.5, st.activity.speechRate * 0.7));
});
async function help(kind, btn) {
  btn.disabled = true;
  try {
    const r = await api(`/api/sessions/${st.sessionId}/help`, { method: "POST", body: JSON.stringify({ kind }) });
    addBubble("help", r.text);
  } catch (e) {
    setError("convoError", e.message);
  } finally {
    btn.disabled = false;
  }
}
$("translateBtn").addEventListener("click", (e) => help("translate", e.currentTarget));
$("hintBtn").addEventListener("click", (e) => help("hint", e.currentTarget));

$("endBtn").addEventListener("click", () => {
  const a = st.activity;
  if (st.turns < a.minTurns && !confirm(`Vous n'avez fait que ${st.turns} échange(s) sur ${a.minTurns} demandés. Terminer quand même ?`)) return;
  finish();
});

// ---------------------------------------------------------------- end

let finishing = false;
async function finish() {
  if (finishing) return;
  finishing = true;
  st.ended = true;
  clearInterval(st.timer);
  if (st.listening) { st.listening = false; await listener.stop({ discard: true }); }
  speaker.stop();
  show("done");
  $("feedback").replaceChildren();
  $("doneMsg").replaceChildren(el("span", { class: "spinner" }), " Analyse de votre conversation en cours… (jusqu'à une minute)");
  // let the last audio clip finish uploading (at most 15 s)
  await Promise.race([Promise.allSettled([...uploads]), new Promise((r) => setTimeout(r, 15000))]);
  try {
    const r = await api(`/api/sessions/${st.sessionId}/finish`, { method: "POST", body: "{}" });
    localStorage.removeItem(STORE);
    renderFeedback(r);
  } catch (e) {
    $("doneMsg").textContent = `Votre conversation est enregistrée. (${e.message})`;
  } finally {
    finishing = false;
  }
}

function renderFeedback(r) {
  const fb = r.feedback;
  if (!fb) {
    $("doneMsg").textContent = r.note || "Votre conversation est enregistrée. Votre enseignant·e vous donnera un retour.";
    return;
  }
  $("doneMsg").textContent = "Voici un premier retour proposé par l'IA. C'est votre enseignant·e qui décide de la note finale.";
  const out = $("feedback");
  if (fb.comment) out.append(el("div", { class: "card" }, el("h2", {}, "Commentaire"), el("p", {}, fb.comment)));
  if (fb.criteria) {
    const t = el("table", {}, el("tr", {}, el("th", {}, "Critère"), el("th", {}, "Points"), el("th", {}, "Justification")));
    for (const c of fb.criteria) t.append(el("tr", {}, el("td", {}, c.name), el("td", { class: "score" }, `${c.score}/${c.max}`), el("td", {}, c.justification)));
    t.append(el("tr", {}, el("td", {}, el("strong", {}, "Total proposé")), el("td", { class: "score" }, `${fb.total}/${fb.max}`), el("td", {})));
    out.append(el("div", { class: "card" }, el("h2", {}, "Grille"), t));
  }
  const lists = el("div", { class: "grid2" });
  if (fb.strengths?.length) lists.append(el("div", { class: "card" }, el("h3", {}, "Points forts"), el("ul", { class: "tight" }, ...fb.strengths.map((s) => el("li", {}, s)))));
  if (fb.improvements?.length) lists.append(el("div", { class: "card" }, el("h3", {}, "À travailler"), el("ul", { class: "tight" }, ...fb.improvements.map((s) => el("li", {}, s)))));
  out.append(lists);
  if (fb.errors?.length) {
    const t = el("table", {}, el("tr", {}, el("th", {}, "Vous avez dit"), el("th", {}, "On dit plutôt"), el("th", {}, "Pourquoi")));
    for (const e of fb.errors) t.append(el("tr", {}, el("td", {}, e.quote), el("td", {}, el("strong", {}, e.correction)), el("td", {}, e.explanation)));
    out.append(el("div", { class: "card" }, el("h2", {}, "Corrections"), t));
  }
}

$("downloadBtn").addEventListener("click", () => {
  const a = st.activity;
  const lines = [`${a.title} (${a.level})`, `${$("name").value} — ${new Date().toLocaleString("fr-FR")}`, ""];
  for (const m of st.transcript) {
    if (m.role === "ai") lines.push(`IA : ${m.text}`);
    else if (m.role === "student") lines.push(`Moi : ${m.text}`);
  }
  const blob = new Blob([lines.join("\n\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  el("a", { href: url, download: `conversation-${a.code}.txt` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

$("againBtn").addEventListener("click", () => {
  st.sessionId = null; st.transcript = []; st.turns = 0; st.ended = false;
  $("consent").checked = false;
  updateStart();
  $("startBtn").disabled = true;
  show("brief");
});

// ---------------------------------------------------------------- resume after reload

(async function resume() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(STORE) || "null"); } catch { saved = null; }
  if (!saved?.id) return;
  try {
    const s = await api(`/api/sessions/${saved.id}`);
    if (s.status !== "active") { localStorage.removeItem(STORE); return; }
    if (s.elapsedMin > s.activity.timeLimitMin + 4) { localStorage.removeItem(STORE); return; }
    st.sessionId = s.sessionId;
    st.activity = s.activity;
    st.code = s.activity.code;
    st.transcript = s.transcript;
    st.turns = s.turns;
    st.startMs = Date.now() - s.elapsedMin * 60000;
    const box = $("joinError");
    box.className = "notice";
    box.replaceChildren(
      el("span", {}, `Une conversation est en cours (« ${s.activity.title} »). `),
      el("button", {
        class: "small primary",
        onclick: async () => {
          unlockAudio();
          await renderBrief(s.activity);
          enterConversation();
          setStatus("Conversation reprise. À vous !");
        },
      }, "Reprendre"),
      " ",
      el("button", { class: "small", onclick: () => { localStorage.removeItem(STORE); box.classList.add("hidden"); } }, "Ignorer"),
    );
    box.classList.remove("hidden");
  } catch {
    localStorage.removeItem(STORE);
  }
})();
