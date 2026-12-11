import { support, browserInfo, Listener, frenchVoices, getMic, releaseMic, holdMic, onVoicesChanged, canRecordWhileListening } from "/speech.js";
import { createAvatar, describePersona } from "/avatar.js";
import { renderScene, SCENES } from "/scenes.js";
import { VoiceOut, setRecordingTap, voiceAudioContext } from "/voice.js";
import { ConversationRecorder } from "/recorder.js";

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
  for (const k of kids) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}
function setError(id, msg) {
  const box = $(id);
  box.textContent = msg || "";
  box.classList.toggle("hidden", !msg);
}
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

async function api(path, opts = {}) {
  let res;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 60_000);
  try {
    res = await fetch(path, {
      ...opts,
      signal: ctrl.signal,
      headers: { "content-type": "application/json", ...(opts.headers || {}) },
    });
  } catch (e) {
    throw Object.assign(new Error(e?.name === "AbortError"
      ? "The server is taking too long to answer."
      : "No internet connection. Check your network and try again."), { code: "offline", retryable: true });
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { code: data.code, status: res.status, turn: data.turn, retryable: data.retryable });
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
  busy: false,      // waiting for the server (turn or help)
  starting: false,  // the microphone is starting
  ended: false,
  pending: null,    // last student turn that failed to send
  listening: false,
  timer: null,
  forceText: false, // show AI text because no French voice is available
  events: [],       // repeat / slower presses since the last turn
  micTested: false,
  inflight: null,   // promise of the turn being sent
  // Hands-free turn-taking
  paused: false,    // the student paused automatic listening
  heard: false,     // some text was recognised in the current turn
  listenAt: 0,      // when listening started in this turn
  quietNoticed: false,
  listenSoon: null, // timer that starts listening after the partner speaks
  autoTimer: null,  // end-of-turn detector
  draft: null,      // an answer heard before the student left the page, not sent yet
};

// Stage (scene + avatar + voice)
const stage = { scene: null, avatar: null, voice: null, live: null, briefScene: null, briefAvatar: null };
let voiceName = localStorage.getItem("oralfle.voice") || "";

const listener = new Listener({
  onInterim: (t) => {
    $("interim").textContent = t || "…";
    if (t && recState.rec && recState.heardAt === null) recState.heardAt = recState.rec.elapsedMs();
    if (st.listening && !!t !== st.heard) { st.heard = !!t; updateMic(); }
  },
  onError: (code, partial) => onListenError(code, partial),
});

const MIC_MSG = {
  "not-allowed": "The microphone is blocked. Allow microphone access in your browser (the icon left of the address bar), then try again.",
  "service-not-allowed": "Speech recognition is turned off on this device. On iPhone/iPad: Settings › General › Keyboard › turn on Dictation, and check Settings › Siri.",
  "audio-capture": "No microphone found, or another app is using it. Plug in a headset with a microphone, or close other apps that use the mic.",
  "network": "Speech recognition needs the internet and your browser's speech service. Check your connection; if you use Brave or another privacy browser, switch to Chrome, Edge or Safari.",
  "language-not-supported": "French speech recognition is not available in this browser. Use Chrome, Edge or Safari.",
  "start-failed": "Speech recognition could not start. Reload the page and try again.",
  "time-limit": "You have been speaking for a long time, so your answer was sent.",
};

function onListenError(code, partial) {
  const onBrief = !$("brief").classList.contains("hidden");
  if (onBrief) {
    clearTimeout(micTest); micTest = null;
    $("testMic").textContent = "🎙 Test microphone";
    $("micTestOut").textContent = MIC_MSG[code] || "There was a problem with speech recognition. Try again.";
    return;
  }
  st.listening = false;
  stopAutoTimer();
  // Hands-free: don't restart by itself after a real error; the student taps the mic to try again.
  if (auto() && code !== "time-limit") st.paused = true;
  stage.avatar?.setState("idle");
  if (code === "time-limit") {
    recState.endAt = recState.rec ? recState.rec.elapsedMs() : null;
    listener.stop().then((r) => {
      if (r?.text) sendTurn({ text: r.text, confidence: r.confidence, alternatives: r.alternatives, audio: r.audio, typed: false, turnId: uuid() });
      else {
        // Silent for the whole time: nothing to send; hands-free listens again, tap mode waits for a tap.
        recState.endAt = null;
        $("interim").textContent = "";
        updateMic();
        if (auto()) scheduleListen();
      }
    });
    updateMic();
    return;
  }
  updateMic();
  const box = $("convoError");
  box.replaceChildren(el("span", {}, (MIC_MSG[code] || "There was a problem with speech recognition. Try again.") + " "));
  if (partial) {
    if (st.activity.allowTyping) {
      $("typeInput").value = partial;
      box.append(el("span", {}, "What was heard is in the text box: correct it if needed and press Send."));
    } else {
      box.append(el("button", {
        class: "small", onclick: () => { setError("convoError", ""); sendTurn({ text: partial, typed: false, turnId: uuid() }); },
      }, `Send what was heard: “${partial.slice(0, 60)}${partial.length > 60 ? "…" : ""}”`));
    }
  }
  box.classList.remove("hidden");
}

// ---------------------------------------------------------------- join

const params = new URLSearchParams(location.search);
$("code").value = (params.get("a") || localStorage.getItem("oralfle.code") || "").toUpperCase();
// Names and student numbers are not pre-filled: lab computers are shared.

$("joinBtn").addEventListener("click", join);
for (const id of ["code", "name", "sid"]) $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") join(); });

async function join() {
  setError("joinError", "");
  const code = $("code").value.trim().toUpperCase();
  const name = $("name").value.trim();
  if (!code) return setError("joinError", "Enter the activity code.");
  if (!name) return setError("joinError", "Enter your name.");
  $("joinBtn").disabled = true;
  try {
    const a = await api(`/api/activity/${encodeURIComponent(code)}`);
    localStorage.setItem("oralfle.code", code);
    st.code = code;
    st.activity = a;
    show("brief");
    await renderBrief(a);
  } catch (e) {
    show("join");
    setError("joinError", e.message);
  } finally {
    $("joinBtn").disabled = false;
  }
}

// ---------------------------------------------------------------- brief

const LEVEL_TXT = { A1: "A1 · Beginner", A2: "A2 · Elementary", B1: "B1 · Intermediate", B2: "B2 · Upper-intermediate", C1: "C1 · Advanced" };

function personaLine(a) {
  const p = a.persona || {};
  const scene = SCENES[a.scene]?.label || "";
  return [p.name, p.role, scene].filter(Boolean).join(" · ");
}

function chip(text, title, cls = "") { return el("span", { class: `chip ${cls}`, title: title || "" }, text); }

async function renderBrief(a) {
  $("rehearsalBanner").classList.toggle("hidden", !a.rehearsal);
  $("topActivity").textContent = a.title;
  $("bLevel").textContent = LEVEL_TXT[a.level] || a.level;
  $("bFormat").textContent = a.formatLabel || "";
  $("bTitle").textContent = a.title;
  $("bInstrEn").textContent = a.studentInstructionsEn || a.studentInstructions || "";
  $("bInstr").textContent = a.studentInstructions || "";
  $("bInstrFrWrap").classList.toggle("hidden", !a.studentInstructions || !a.studentInstructionsEn);
  $("bRoles").textContent = [a.studentRole && `You: ${a.studentRole}`, a.persona?.name && `Your partner: ${a.persona.name}${a.persona.role ? `, ${a.persona.role}` : ""}`].filter(Boolean).join(" · ");
  const goals = $("bGoals"); goals.replaceChildren(...(a.goals || []).map((g) => el("li", {}, g)));
  $("bGoalsWrap").classList.toggle("hidden", !(a.goals || []).length);
  const f = a.focus || { grammar: [], functions: [] };
  $("bFocus").replaceChildren(
    ...f.functions.map((x) => chip(x.label, x.fr, "fn")),
    ...f.grammar.map((x) => chip(x.label, x.fr, "gr")),
  );
  $("bFocusWrap").classList.toggle("hidden", !f.functions.length && !f.grammar.length);
  $("bLimits").textContent = `Up to ${a.timeLimitMin} min · speak at least ${a.minTurns} times (at most ${a.maxTurns}).`;
  $("bHowTo").replaceChildren(...(a.turnTaking === "tap" || !support.recognition
    ? ["Tap the microphone to speak, tap again to send. On a computer you can also press ", el("span", { class: "kbd" }, "Space"), "."]
    : [el("strong", {}, "Hands-free: "), "just talk, no need to click. When your partner stops speaking, the microphone turns on by itself; when you stop talking for a moment, your answer is sent. ",
      "Need to think? Press “Pause” or “More time”. Use headphones, so the microphone doesn't hear your partner's voice."]));
  $("bRubric").replaceChildren(...a.rubric.map((c) => el("li", {}, el("strong", {}, `${c.name} (/${c.max}) `), c.description || "")));
  const recording = a.recordAudio && canRecordWhileListening();
  const recordsAll = wantsRecording(a);
  $("bAudioNote").textContent = recordsAll ? ", the recording of the whole conversation" : recording ? ", the audio recording of your answers" : "";
  $("bRecNote").classList.toggle("hidden", !recordsAll);
  $("bVoiceNote").textContent = a.avatarMode === "photoreal"
    ? "; the partner's lines are turned into video by HeyGen LiveAvatar"
    : a.voiceEngine === "elevenlabs" ? "; the partner's lines are turned into speech by ElevenLabs" : "";

  // Scene preview
  stage.briefScene?.destroy(); stage.briefAvatar?.destroy();
  const box = $("briefStage");
  box.replaceChildren();
  box.setAttribute("aria-label", `${SCENES[a.scene]?.label || "Scene"}: ${describePersona(a.persona)}`);
  if (a.avatarMode !== "none") stage.briefAvatar = createAvatar(box, a.persona);
  stage.briefScene = renderScene(box, a.scene, a.props || null);
  stage.briefAvatar?.setExpression("smile");
  $("briefPersona").textContent = personaLine(a);

  // Browser checks
  const b = browserInfo();
  const warn = [];
  if (!support.recognition) {
    warn.push(b.firefox
      ? "Firefox cannot recognise speech. Please use Chrome, Edge or Safari."
      : "This browser cannot recognise speech. Please use an up-to-date Chrome, Edge or Safari.");
    if (a.allowTyping) warn.push("You can still type your answers, but this activity is meant to be spoken.");
  }
  if (b.ios && !b.safari) warn.push("On iPhone/iPad, speech recognition works best in Safari.");
  if (b.brave || b.opera) warn.push("Brave and Opera often block speech recognition. If the microphone test fails, use Chrome, Edge or Safari.");
  if (a.recordConversation && !recordsAll && support.recognition) warn.push("Your teacher asked to record the whole conversation, but this device or browser cannot record it while recognising speech: only the text will be saved. Use a computer with Chrome or Edge if you can.");
  if (a.recordAudio && !canRecordWhileListening()) warn.push("Your teacher asked for audio recordings, but phones cannot record and recognise speech at the same time: only the text of your answers will be saved. Use a computer if you can.");
  await initVoice(a);
  if (st.forceText) {
    warn.push("No French voice is installed on this device, so the partner's lines will be shown as text. (Windows: Settings › Time & language › Speech; macOS/iOS: Settings › Accessibility › Spoken Content › Voices.)");
  }
  $("browserWarn").replaceChildren(...warn.map((w) => el("p", {}, w)));
  $("browserWarn").classList.toggle("hidden", !warn.length);
  $("testMic").disabled = !support.recognition;
  updateStart();
}

async function initVoice(a) {
  const voices = await frenchVoices(a.persona?.gender || "");
  const engine = a.avatarMode === "photoreal" ? "photoreal" : a.voiceEngine;
  st.forceText = engine === "browser" && (!support.synthesis || !voices.length);
  const sel = $("voiceSel");
  sel.replaceChildren(...voices.map((v) => el("option", { value: v.name }, `${v.name} (${v.lang})`)));
  if (voiceName && voices.some((v) => v.name === voiceName)) sel.value = voiceName;
  else voiceName = sel.value || "";
  // The choice only matters for the device's own voices.
  $("voiceSelWrap").classList.toggle("hidden", engine !== "browser" || voices.length < 2);
  stage.voice?.stop();
  stage.voice = new VoiceOut({ engine: engine === "photoreal" ? "browser" : engine, sessionId: st.sessionId || "", avatar: stage.briefAvatar, persona: a.persona, browserVoice: voiceName });
  await stage.voice.init();
}

onVoicesChanged(async () => {
  if (!st.activity || !st.forceText) return;
  const voices = await frenchVoices();
  if (voices.length) {
    st.forceText = false;
    await initVoice(st.activity);
    if (!$("brief").classList.contains("hidden")) renderBrief(st.activity);
  }
});

$("voiceSel").addEventListener("change", async () => {
  voiceName = $("voiceSel").value;
  localStorage.setItem("oralfle.voice", voiceName);
  await initVoice(st.activity);
  stage.voice.speak("Bonjour ! Voici ma voix.", st.activity.speechRate);
});

$("testSpeaker").addEventListener("click", () => {
  VoiceOut.unlock();
  stage.voice?.speak("Bonjour ! Si vous m'entendez bien, tout fonctionne.", st.activity?.speechRate || 1);
});

let micTest = null;
$("testMic").addEventListener("click", async () => {
  const out = $("micTestOut");
  if (micTest) {
    clearTimeout(micTest);
    micTest = null;
    $("testMic").textContent = "🎙 Test microphone";
    const r = await listener.stop();
    if (r && r.text) {
      st.micTested = true;
      out.textContent = `✓ Heard: “${r.text}”`;
    } else {
      out.textContent = "Nothing was heard. Check that the right microphone is selected and speak closer to it.";
    }
    updateStart();
    return;
  }
  stage.voice?.stop();
  out.textContent = "Say: « Bonjour, je m'appelle… » then press Stop.";
  $("testMic").textContent = "⏹ Stop";
  try {
    // Test exactly what the conversation will use (recording + recognition).
    await listener.start({ record: st.activity.recordAudio });
    micTest = setTimeout(() => { if (micTest) $("testMic").click(); }, 8000);
  } catch (e) {
    $("testMic").textContent = "🎙 Test microphone";
    out.textContent = e?.name === "NotAllowedError"
      ? "The microphone is blocked: allow it in your browser settings."
      : "The microphone could not start.";
  }
});

function canSpeak() { return support.recognition; }
function updateStart() {
  const ok = $("consent").checked && (canSpeak() || st.activity?.allowTyping);
  $("startBtn").disabled = !ok;
  $("startHint").classList.toggle("hidden", st.micTested || !canSpeak());
}
$("consent").addEventListener("change", updateStart);

$("startBtn").addEventListener("click", async () => {
  setError("startError", "");
  VoiceOut.unlock();
  let liveUnlock = null;
  if (st.activity.avatarMode === "photoreal") {
    // Must run inside the click so the video may play with sound.
    try { liveUnlock = (await import("/liveavatar.js")).unlockLiveAvatarAudio(); } catch { /* ignore */ }
  }
  void liveUnlock;
  if (micTest) { clearTimeout(micTest); micTest = null; await listener.stop({ discard: true }); $("testMic").textContent = "🎙 Test microphone"; }
  $("startBtn").disabled = true;
  try {
    const b = browserInfo();
    const r = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        code: st.code, name: $("name").value.trim(), studentId: $("sid").value.trim(),
        clientInfo: `${navigator.userAgent.slice(0, 200)} | rec:${support.recognition} tts:${support.synthesis} mobile:${b.mobile} mic:${st.micTested}`,
      }),
    });
    st.sessionId = r.sessionId;
    st.activity = r.activity;
    st.transcript = [{ role: "ai", text: r.opening }];
    st.turns = 0;
    st.ended = false;
    st.pending = null;
    st.events = [];
    st.startMs = Date.now();
    finishing = false;
    $("interim").textContent = "";
    $("typeInput").value = "";
    setError("convoError", "");
    sessionStorage.setItem(STORE, JSON.stringify({ id: r.sessionId }));
    // Whole-conversation recording: started from this click (so audio may start), on the same mic stream
    // as recognition. It runs alongside the stage setup; the opening line waits for it (a few seconds at most).
    const recReady = startRecording();
    await enterConversation();
    await Promise.race([recReady, new Promise((res) => setTimeout(res, 4000))]);
    if (stage.live?.audioStream) recState.rec?.addPartnerSource(stage.live.audioStream);
    setExpression(r.expression || "smile");
    say(r.opening, undefined, 0); // hands-free: listening starts when the opening line ends
  } catch (e) {
    setError("startError", e.message);
    $("startBtn").disabled = false;
  }
});

// ---------------------------------------------------------------- conversation

async function buildStage() {
  const a = st.activity;
  stage.scene?.destroy(); stage.avatar?.destroy();
  if (stage.live) { try { await stage.live.disconnect(); } catch { /* ignore */ } stage.live = null; }
  const box = $("stage");
  const live = $("liveBox");
  box.replaceChildren(live);
  live.classList.add("hidden");
  live.replaceChildren();
  box.setAttribute("aria-label", `${SCENES[a.scene]?.label || "Scene"}: ${describePersona(a.persona)}`);
  stage.avatar = a.avatarMode === "none" ? null : createAvatar(box, a.persona);
  stage.scene = renderScene(box, a.scene, a.props || null);
  $("convoPersona").textContent = personaLine(a);

  let engine = a.voiceEngine;
  if (a.avatarMode === "photoreal") {
    try {
      setStatus("Connecting to your conversation partner…");
      const info = await api(`/api/sessions/${st.sessionId}/liveavatar/start`, { method: "POST", body: "{}", timeoutMs: 30_000 });
      const { connectLiveAvatar } = await import("/liveavatar.js");
      live.classList.remove("hidden");
      stage.live = await connectLiveAvatar(live, info, {
        onAudioTrack: (stream) => recState.rec?.addPartnerSource(stream),
        onState: (s) => {
          if (s === "ended" || s === "error") {
            // The video stopped (time limit or network): carry on with the illustrated avatar.
            live.classList.add("hidden");
            stage.live = null;
            if (stage.voice) { stage.voice.engine = a.voiceEngine === "elevenlabs" ? "elevenlabs" : "browser"; stage.voice.live = null; }
          }
        },
      });
      engine = "photoreal";
    } catch (e) {
      live.classList.add("hidden");
      stage.live = null;
      const n = $("convoNotice");
      n.textContent = `The photoreal avatar is not available (${e.message}). Continuing with the illustrated partner.`;
      n.classList.remove("hidden");
    }
  }
  stage.voice?.stop();
  stage.voice = new VoiceOut({ engine, sessionId: st.sessionId, avatar: stage.avatar, live: stage.live, persona: a.persona, browserVoice: voiceName });
  await stage.voice.init();
}

async function enterConversation() {
  const a = st.activity;
  $("cTitle").textContent = a.title;
  $("convoNotice").classList.add("hidden");
  const f = a.focus || { grammar: [], functions: [] };
  $("cFocus").replaceChildren(...f.functions.map((x) => chip(x.label, x.fr, "fn")), ...f.grammar.map((x) => chip(x.label, x.fr, "gr")));
  $("transcript").replaceChildren();
  for (const m of st.transcript) addBubble(m.role, m.text);
  $("translateBtn").classList.toggle("hidden", !a.allowEnglishHelp);
  $("hintBtn").classList.toggle("hidden", !a.allowEnglishHelp);
  $("typeWrap").classList.toggle("hidden", !a.allowTyping);
  $("micBtn").closest(".micwrap").classList.toggle("hidden", !canSpeak());
  $("autoControls").classList.toggle("hidden", !auto());
  st.paused = false;
  setMoreTime(moreTime);
  show("convo");
  clearInterval(st.timer);
  st.timer = setInterval(tick, 1000);
  tick();
  updateMic();
  await buildStage();
  updateMic();
}

function tick() {
  const a = st.activity;
  const sec = Math.floor((Date.now() - st.startMs) / 1000);
  const mm = Math.floor(sec / 60), ss = String(sec % 60).padStart(2, "0");
  $("cTimer").textContent = `${mm}:${ss} / ${a.timeLimitMin}:00`;
  $("cTurns").textContent = `${st.turns}/${a.maxTurns} turns`;
  if (sec > a.timeLimitMin * 60 + 4 * 60 && !st.ended) finish(); // hard stop
}

function aiTextMode() {
  if (st.forceText) return "always";
  return st.activity.showAiText;
}

function addBubble(role, text) {
  const box = $("transcript");
  const who = { ai: st.activity?.persona?.name || "Partner", student: "Me", help: "Help" }[role];
  const cls = role === "student" ? "me" : role;
  const t = el("span", { class: "text", lang: role === "help" ? "en" : "fr" }, text);
  const b = el("div", { class: `bubble ${cls}` }, el("span", { class: "who" }, who), t);
  if (role === "ai") {
    const mode = aiTextMode();
    if (mode !== "always") {
      b.classList.add("masked");
      t.setAttribute("aria-hidden", "true");
      if (mode === "on_request") {
        b.append(el("br"), el("button", {
          class: "reveal small",
          onclick: (e) => { b.classList.remove("masked"); t.removeAttribute("aria-hidden"); e.target.remove(); st.events.push("show_text"); },
        }, "Show text"));
      }
    }
  }
  box.append(b);
  box.scrollTop = box.scrollHeight;
  return b;
}

function showSubtitle(text) {
  const s = $("subtitle");
  if (aiTextMode() !== "always" || !text) { s.classList.add("hidden"); return; }
  s.textContent = text;
  s.classList.remove("hidden");
}

function setStatus(s) { $("status").textContent = s; }

// The partner's facial expression (from the tag at the start of each AI line).
function setExpression(e) {
  stage.avatar?.setExpression(e);
  $("stage").dataset.expression = e;
}

function updateMic() {
  const btn = $("micBtn");
  const hf = auto();
  const speaking = !!stage.voice?.speaking;
  btn.classList.toggle("listening", st.listening);
  btn.classList.toggle("paused", hf && st.paused && !st.listening);
  btn.disabled = st.busy || st.ended || st.starting;
  btn.setAttribute("aria-label", st.listening ? (hf ? "Send my answer now" : "Send my answer")
    : hf && speaking ? "Interrupt and speak" : hf && st.paused ? "Resume" : "Speak");
  $("cancelBtn").classList.toggle("hidden", !st.listening || (hf && !st.heard));
  $("typeSend").disabled = st.busy || st.ended || (st.listening && !auto());
  $("endBtn").disabled = st.busy || st.ended;
  const pause = $("pauseBtn");
  pause.textContent = st.paused ? "▶ Resume" : "⏸ Pause";
  pause.disabled = st.ended || st.starting;
  const noVoice = st.forceText;
  // Hands-free: the help buttons work while listening until the student starts answering.
  const listenBlocks = st.listening && (!hf || st.heard);
  for (const id of ["repeatBtn", "slowerBtn", "translateBtn", "hintBtn"]) {
    if (!$(id).classList.contains("hidden")) $(id).disabled = st.busy || listenBlocks || st.starting || st.ended || (/repeat|slower/.test(id) && noVoice);
  }
  const label = $("micLabel");
  if (!label.classList.contains("sending")) {
    label.textContent = !hf || st.ended || st.busy ? ""
      : st.listening ? (st.heard ? "Tap to send now" : "")
      : speaking ? "Tap to interrupt" : "";
  }
  const name = st.activity?.persona?.name || "Your partner";
  if (st.ended) setStatus("The conversation is over.");
  else if (st.listening && hf) {
    setStatus(st.quietNoticed && !st.heard ? "Take your time — speak when you're ready, or tap Pause."
      : "Listening… just speak. Your answer is sent when you pause.");
  } else if (st.listening) setStatus("Listening… Tap again to send.");
  else if (st.busy) setStatus(`${name} is thinking…`);
  else if (speaking) setStatus(`${name} is speaking… (tap the microphone to interrupt)`);
  else if (hf && st.paused) setStatus("Paused. Tap the microphone when you're ready.");
  else if (hf && document.activeElement === $("typeInput")) setStatus("Your turn! Type your answer, or click outside the box to speak.");
  else if (hf) setStatus("Your turn! Just speak.");
  else setStatus(canSpeak() ? "Your turn! Tap the microphone to speak." : "Your turn! Type your answer.");
  if (!speaking) stage.avatar?.setState(st.listening ? "listening" : st.busy ? "thinking" : "idle");
}

let sayToken = 0;
// aiIndex: for a new AI line (0 = opening, N = reply to turn N), marks where it starts in the recording.
async function say(text, rate, aiIndex) {
  const my = ++sayToken;
  showSubtitle(text);
  const mark = markAiLineSoon(aiIndex);
  if (st.forceText || !stage.voice) { flushAiMark(mark); updateMic(); scheduleListen(); return; }
  // The realistic voice marks the line when its audio starts (recording tap); other voices start right away.
  if (stage.voice.engine !== "elevenlabs") flushAiMark(mark);
  const p = stage.voice.speak(text, rate || st.activity.speechRate);
  updateMic();
  await p;
  flushAiMark(mark);
  updateMic();
  // Hands-free: the student's turn starts when the partner has finished speaking.
  if (my === sayToken) scheduleListen();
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
  if (st.busy || st.ended || st.starting) return;
  setError("convoError", "");
  if (!st.listening) {
    // Hands-free: this also resumes after a pause, or interrupts the partner.
    st.paused = false;
    await startListening();
    return;
  }
  if (auto() && !listener.currentText()) {
    setStatus("I haven't heard anything yet — just speak.");
    return;
  }
  await endTurn();
}

async function startListening() {
  if (st.listening || st.busy || st.ended || st.starting) return;
  clearTimeout(st.listenSoon);
  dropDraft();
  stage.voice?.stop();
  $("interim").textContent = "…";
  st.listening = true;
  st.starting = true;
  st.heard = false;
  st.quietNoticed = false;
  st.listenAt = Date.now();
  recState.listenAt = recState.rec ? recState.rec.elapsedMs() : null;
  recState.heardAt = null;
  updateMic();
  try {
    await listener.start({ record: st.activity.recordAudio, meter: auto() });
  } catch {
    st.listening = false;
    if (auto()) st.paused = true;
    setError("convoError", "Speech recognition could not start.");
  }
  st.starting = false;
  if (!listener.active) st.listening = false;
  if (st.listening && auto()) startAutoTimer();
  updateMic();
}

// Ends the student's turn and sends what was heard.
async function endTurn() {
  if (!st.listening || st.busy) return;
  st.listening = false;
  st.busy = true;
  stopAutoTimer();
  updateMic();
  setStatus("Transcribing…");
  recState.endAt = recState.rec ? recState.rec.elapsedMs() : null;
  const r = await listener.stop();
  st.busy = false;
  $("interim").textContent = "";
  if (!r || !r.text) {
    updateMic();
    if (auto()) scheduleListen();
    else setStatus("I didn't hear anything. Tap the microphone and speak a little louder.");
    return;
  }
  await sendTurn({ text: r.text, confidence: r.confidence, alternatives: r.alternatives, audio: r.audio, typed: false, turnId: uuid() });
}

// Stops listening and throws away what was heard.
async function stopListening() {
  clearTimeout(st.listenSoon);
  if (!st.listening) return;
  st.listening = false;
  st.heard = false;
  stopAutoTimer();
  await listener.stop({ discard: true });
  $("interim").textContent = "";
}

// ---------------------------------------------------------------- hands-free turn-taking

function auto() { return !!st.activity && st.activity.turnTaking !== "tap" && canSpeak(); }

let moreTime = localStorage.getItem("oralfle.moreTime") === "1";
function setMoreTime(on) {
  moreTime = on;
  localStorage.setItem("oralfle.moreTime", on ? "1" : "0");
  $("moreTimeBtn").setAttribute("aria-pressed", String(on));
}
$("moreTimeBtn").addEventListener("click", () => setMoreTime(!moreTime));

function canAutoListen() {
  return auto() && !st.paused && !st.listening && !st.busy && !st.ended && !st.starting && !st.pending && !finishing
    && !stage.voice?.speaking && !document.hidden && !$("convo").classList.contains("hidden")
    // The student is typing: don't open the mic under their keyboard.
    && document.activeElement !== $("typeInput") && !$("typeInput").value.trim();
}

// Starts listening shortly after the partner stops speaking (never while it speaks).
function scheduleListen(delay = 300) {
  clearTimeout(st.listenSoon);
  if (!auto()) return;
  st.listenSoon = setTimeout(() => { if (canAutoListen()) startListening(); }, delay);
}

// How long a silence ends the turn: the teacher's pause, longer after very short answers
// (learners pause and say "euh"), longer if the student asked for more time.
function pauseNeededMs(text) {
  const words = text.split(/\s+/).filter(Boolean).length;
  return (st.activity.pauseSec || 1.8) * 1000 + (words <= 2 ? 1000 : 0) + (moreTime ? 1500 : 0)
    + (listener.pendingInterim ? 300 : 0);
}

function startAutoTimer() {
  stopAutoTimer();
  st.autoTimer = setInterval(autoTick, 100);
}
function stopAutoTimer() {
  clearInterval(st.autoTimer);
  st.autoTimer = null;
  setCountdown(0);
}

function setCountdown(p) {
  const ring = $("micRing");
  const on = p > 0;
  ring.classList.toggle("counting", on);
  ring.style.setProperty("--p", String(Math.min(1, p)));
  const label = $("micLabel");
  if (on !== label.classList.contains("sending")) {
    label.classList.toggle("sending", on);
    if (on) label.textContent = "Sending…";
    else updateMic();
  }
}

const ANDROID = !!browserInfo().android;
const ANDROID_IDLE_MS = 15000;
function autoTick() {
  if (!st.listening || st.starting || st.busy || !auto()) return;
  const now = Date.now();
  const text = listener.currentText();
  if (!text) {
    setCountdown(0);
    // Android restarts recognition every few seconds of silence (often with a system beep):
    // after a long silence, pause and let the student tap the mic when ready.
    if (ANDROID && now - st.listenAt > ANDROID_IDLE_MS) {
      st.paused = true;
      stopListening().then(updateMic);
      return;
    }
    if (!st.quietNoticed && now - st.listenAt > 20000) { st.quietNoticed = true; updateMic(); }
    return;
  }
  // Silence = no new words recognised AND (where we can hear the mic) nothing audible.
  let last = Math.max(listener.lastHeardAt || 0, st.listenAt);
  const m = listener.meter;
  // The mic level only extends a pause for a few seconds without new words, so background noise
  // (a fan, a TV) cannot hold the turn open forever.
  if (m?.ready) last = Math.max(last, Math.min(m.loud ? now : m.lastLoudAt, last + 4000));
  const need = pauseNeededMs(text);
  const left = need - (now - last);
  if (left <= 0) { endTurn(); return; }
  const span = Math.min(1500, need * 0.6); // the visible countdown, over the last part of the pause
  setCountdown(left <= span ? 1 - left / span : 0);
}

$("pauseBtn").addEventListener("click", async () => {
  if (st.paused) { st.paused = false; setError("convoError", ""); if (canAutoListen()) await startListening(); else updateMic(); return; }
  st.paused = true;
  await stopListening();
  updateMic();
});

// Hands-free: repeat/slower/translate/hint pause listening (nothing has been said yet), then listening resumes.
async function pauseForHelp() {
  if (!st.listening) return true;
  if (listener.currentText() || st.starting) return false;
  await stopListening();
  return true;
}

document.addEventListener("visibilitychange", async () => {
  if (!auto() || $("convo").classList.contains("hidden") || st.ended) return;
  if (document.hidden) {
    clearTimeout(st.listenSoon);
    if (st.listening && !st.starting) {
      // Mid-answer (looking up a word, a notification): keep what was heard and let the student decide on return.
      if (listener.currentText()) await holdDraft();
      else { await stopListening(); updateMic(); }
    }
  } else if (!st.draft) scheduleListen();
});

// Stops listening but keeps what was heard (not sent): the student sends it or starts again.
async function holdDraft() {
  if (!st.listening || st.busy) return;
  st.listening = false;
  st.busy = true;
  stopAutoTimer();
  recState.endAt = recState.rec ? recState.rec.elapsedMs() : null;
  const r = await listener.stop();
  st.busy = false;
  st.heard = false;
  st.paused = true;
  $("interim").textContent = "";
  if (r?.text) {
    const turn = { text: r.text, confidence: r.confidence, alternatives: r.alternatives, audio: r.audio, typed: false, turnId: uuid() };
    st.draft = turn;
    const box = $("convoError");
    box.replaceChildren(
      el("span", {}, `You left the page while answering. What was heard: “${r.text.slice(0, 80)}${r.text.length > 80 ? "…" : ""}” `),
      el("button", { class: "small", type: "button", onclick: () => {
        if (st.draft !== turn || st.busy || st.ended) return;
        st.draft = null; st.paused = false; setError("convoError", ""); sendTurn(turn);
      } }, "Send it"), " ",
      el("button", { class: "small", type: "button", onclick: () => {
        if (st.draft !== turn) return;
        dropDraft(); st.paused = false; setError("convoError", ""); startListening();
      } }, "Start my answer again"));
    box.classList.remove("hidden");
  } else recState.endAt = null;
  updateMic();
}
function dropDraft() {
  if (!st.draft) return;
  st.draft = null;
  recState.endAt = null;
}

$("cancelBtn").addEventListener("click", async () => {
  await stopListening();
  updateMic();
  if (auto()) { st.paused = false; await startListening(); }
});

$("typeSend").addEventListener("click", sendTyped);
$("typeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") sendTyped(); });
// Hands-free: typing pauses listening (what was already heard goes into the box).
$("typeInput").addEventListener("focus", async () => {
  if (!auto() || st.ended) return;
  st.paused = true;
  clearTimeout(st.listenSoon);
  if (st.listening && !st.starting) {
    const heard = listener.currentText();
    await stopListening();
    if (heard && !$("typeInput").value.trim()) $("typeInput").value = heard;
  }
  updateMic();
});
$("typeInput").addEventListener("blur", () => {
  // Left the box after sending a typed answer: hands-free listening carries on.
  if (auto() && !st.paused && !st.ended) scheduleListen();
});
async function sendTyped() {
  const t = $("typeInput").value.trim();
  if (!t || st.busy || st.ended || st.starting) return;
  // The mic reopened while the student was typing: the typed answer wins.
  if (st.listening) {
    if (!auto()) return;
    await stopListening(); updateMic();
  }
  if (st.busy || st.ended) return;
  dropDraft();
  st.paused = false;
  $("typeInput").value = "";
  sendTurn({ text: t, typed: true, turnId: uuid() });
}

function sendTurn(turn, retry = false) {
  const p = doSendTurn(turn, retry);
  st.inflight = p;
  return p.finally(() => { if (st.inflight === p) st.inflight = null; });
}

async function doSendTurn(turn, retry) {
  st.busy = true;
  if (!retry) {
    turn.bubble = addBubble("student", turn.text);
    st.transcript.push({ role: "student", text: turn.text });
    turn.recAt = takeRecAt(turn.typed);
  }
  updateMic();
  const events = st.events.splice(0);
  try {
    const r = await api(`/api/sessions/${st.sessionId}/turn`, {
      method: "POST",
      body: JSON.stringify({ text: turn.text, turnId: turn.turnId, confidence: turn.confidence ?? undefined, alternatives: turn.alternatives, typed: turn.typed, events, recAt: turn.recAt || undefined }),
    });
    st.pending = null;
    st.turns = r.turn;
    st.busy = false;
    if (turn.audio && !turn.uploaded) { turn.uploaded = true; uploadAudio(turn.audio, r.turn); }
    if (finishing) return; // the student pressed End meanwhile
    st.transcript.push({ role: "ai", text: r.reply });
    addBubble("ai", r.reply);
    setExpression(r.expression || "neutral");
    tick();
    if (r.ended) {
      st.ended = true;
      updateMic();
      await say(r.reply, undefined, r.turn);
      finish();
    } else {
      say(r.reply, undefined, r.turn);
    }
  } catch (e) {
    st.busy = false;
    st.events.unshift(...events);
    if (typeof e.turn === "number") st.turns = e.turn;
    if (turn.audio && !turn.uploaded && e.code !== "refusal" && typeof e.turn === "number" && e.turn > 0) {
      turn.uploaded = true; uploadAudio(turn.audio, e.turn);
    }
    updateMic();
    if (e.code === "ended" || e.code === "time_up") { st.ended = true; finish(); return; }
    if (e.code === "refusal" || e.code === "too_many_tries") {
      // This answer was not kept: let the student say it differently.
      turn.bubble?.remove();
      for (let i = st.transcript.length - 1; i >= 0; i--) {
        if (st.transcript[i].role === "student" && st.transcript[i].text === turn.text) { st.transcript.splice(i, 1); break; }
      }
      st.pending = null;
      setError("convoError", e.message);
      scheduleListen();
      return;
    }
    st.pending = turn;
    const box = $("convoError");
    box.replaceChildren(el("span", {}, e.message + " "), el("button", {
      class: "small", onclick: () => { setError("convoError", ""); sendTurn(st.pending, true); },
    }, "Try again"));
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

function lastAi() { return [...st.transcript].reverse().find((m) => m.role === "ai"); }
$("repeatBtn").addEventListener("click", async () => {
  const last = lastAi();
  if (last && await pauseForHelp()) { st.events.push("repeat"); say(last.text); }
});
$("slowerBtn").addEventListener("click", async () => {
  const last = lastAi();
  if (last && await pauseForHelp()) { st.events.push("slower"); say(last.text, Math.max(0.5, st.activity.speechRate * 0.7)); }
});
async function help(kind) {
  if (st.busy || st.ended) return;
  if (!(await pauseForHelp())) return;
  st.busy = true;
  updateMic();
  try {
    const r = await api(`/api/sessions/${st.sessionId}/help`, { method: "POST", body: JSON.stringify({ kind }), timeoutMs: 40_000 });
    addBubble("help", r.text);
  } catch (e) {
    setError("convoError", e.message);
  } finally {
    st.busy = false;
    updateMic();
    scheduleListen(600);
  }
}
$("translateBtn").addEventListener("click", () => help("translate"));
$("hintBtn").addEventListener("click", () => help("hint"));

$("toggleTranscript").addEventListener("click", (e) => {
  const t = $("transcript");
  const hide = !t.classList.contains("hidden");
  t.classList.toggle("hidden", hide);
  e.currentTarget.textContent = hide ? "Show transcript" : "Hide transcript";
  e.currentTarget.setAttribute("aria-expanded", String(!hide));
});

$("endBtn").addEventListener("click", () => {
  const a = st.activity;
  if (st.turns < a.minTurns && !confirm(`You have only spoken ${st.turns} time(s); the activity asks for ${a.minTurns}. End anyway?`)) return;
  finish();
});

// Stop a photoreal avatar session (and its billing) if the page is closed.
window.addEventListener("pagehide", () => {
  if (stage.live && st.sessionId) navigator.sendBeacon?.(`/api/sessions/${st.sessionId}/liveavatar/stop`);
});
// Best effort: upload what the recorder still holds if the tab is closed.
window.addEventListener("pagehide", () => { try { recState.rec?.flushOnPageHide(); } catch { /* ignore */ } });

// ---------------------------------------------------------------- whole-conversation recording
//
// One recording per session (see public/recorder.js): mic + partner voice, uploaded in chunks while the
// conversation goes on. Desktop only (phones cannot record and recognise speech at the same time).
// After a page reload the recording is NOT restarted: a second recorder run cannot be joined to the first
// one, so the server accepts a single run per session and the teacher hears the part before the reload.
// Recording problems never interrupt the conversation.

const recState = {
  rec: null,        // the ConversationRecorder while recording
  held: false,      // we hold the mic stream open (recognition releases it every turn)
  listenAt: null,   // recording positions (ms) for the current student turn
  heardAt: null,
  endAt: null,
  partnerAt: null,  // when the AI line before this turn started
  marked: new Set(),
  pendingMark: null,
};

function wantsRecording(a) {
  return !!a?.recordConversation && support.recognition && canRecordWhileListening() && ConversationRecorder.isSupported();
}

async function startRecording() {
  if (!wantsRecording(st.activity) || !st.sessionId || recState.rec) return;
  Object.assign(recState, { listenAt: null, heardAt: null, endAt: null, partnerAt: null, marked: new Set(), pendingMark: null });
  const rec = new ConversationRecorder({
    sessionId: st.sessionId, runId: uuid(), audioContext: voiceAudioContext(), timesliceMs: 5000,
    onError: (e) => console.warn("Conversation recording:", e?.message || e),
  });
  recState.rec = rec;
  try {
    const stream = await getMic();
    if (recState.rec !== rec) return;
    if (!recState.held) { holdMic(true); recState.held = true; }
    await rec.start(stream);
    if (recState.rec !== rec) { rec.stop(); return; }
    // The photoreal avatar may have connected while the recorder was starting.
    if (stage.live?.audioStream) rec.addPartnerSource(stage.live.audioStream);
    // Realistic voice lines: add their audio to the recording, and mark the line when it starts playing.
    setRecordingTap((src) => {
      rec.addPartnerSource(src);
      const m = recState.pendingMark;
      if (m && !m.sent) { m.at = rec.elapsedMs(); flushAiMark(m); }
    });
    $("cRec").classList.remove("hidden");
  } catch (e) {
    console.warn("Conversation recording could not start:", e?.message || e);
    if (recState.rec === rec) recState.rec = null;
    if (recState.held) { recState.held = false; holdMic(false); }
    $("cRec").classList.add("hidden");
  }
}

// Stops recording and waits (at most timeoutMs) for the last chunks to upload. Never rejects.
async function stopRecording(timeoutMs = 8000) {
  const rec = recState.rec;
  recState.rec = null;
  setRecordingTap(null);
  $("cRec").classList.add("hidden");
  try {
    if (rec) await Promise.race([rec.stop(), new Promise((r) => setTimeout(r, timeoutMs))]);
  } catch { /* ignore */ }
  if (recState.held) { recState.held = false; holdMic(false); }
}

function markAiLineSoon(index) {
  const rec = recState.rec;
  if (!rec || typeof index !== "number" || recState.marked.has(index)) return null;
  recState.marked.add(index);
  const m = { index, at: rec.elapsedMs(), sent: false };
  recState.pendingMark = m;
  return m;
}
function flushAiMark(m) {
  if (!m || m.sent) return;
  m.sent = true;
  recState.partnerAt = m.at;
  if (recState.pendingMark === m) recState.pendingMark = null;
  try { recState.rec?.markAiLine(m.index, m.at); } catch { /* ignore */ }
}

// Where this student turn is in the recording. Recognition reports words a little after they are said.
function takeRecAt(typed) {
  if (!recState.rec) return null;
  const out = {};
  if (recState.partnerAt !== null) out.partnerStartMs = recState.partnerAt;
  if (!typed && recState.listenAt !== null) {
    const end = recState.endAt ?? recState.rec.elapsedMs();
    out.studentStartMs = recState.heardAt !== null ? Math.max(recState.listenAt, recState.heardAt - 1500) : recState.listenAt;
    out.studentEndMs = Math.max(out.studentStartMs, end);
  }
  recState.endAt = null;
  return Object.keys(out).length ? out : null;
}

// ---------------------------------------------------------------- end

let finishing = false;
async function finish() {
  if (finishing) return;
  finishing = true;
  st.ended = true;
  clearInterval(st.timer);
  clearTimeout(st.listenSoon);
  stopAutoTimer();
  if (st.listening) { st.listening = false; await listener.stop({ discard: true }); }
  stage.voice?.stop();
  // Let a turn being sent finish, so the last answer is included in the feedback.
  if (st.inflight) await Promise.race([st.inflight, new Promise((r) => setTimeout(r, 30000))]);
  // The whole-conversation recording stops now (before the partner's video goes) and uploads its last part.
  const recDone = stopRecording(8000);
  if (stage.live) { try { await stage.live.disconnect(); } catch { /* ignore */ } stage.live = null; }
  show("done");
  $("feedback").replaceChildren();
  $("doneMsg").replaceChildren(el("span", { class: "spinner" }), " Preparing your feedback… (this can take a minute or two)");
  // Let the last audio clip finish uploading (at most 15 s).
  await Promise.race([Promise.allSettled([...uploads]), new Promise((r) => setTimeout(r, 15000))]);
  await recDone;
  releaseMic();
  await requestFeedback();
}

async function requestFeedback() {
  try {
    const r = await api(`/api/sessions/${st.sessionId}/finish`, { method: "POST", body: "{}", timeoutMs: 330_000 });
    if (r.status !== "evaluating") sessionStorage.removeItem(STORE);
    renderFeedback(r);
  } catch (e) {
    $("doneMsg").replaceChildren(el("span", {}, `Your conversation is saved. (${e.message}) `), retryButton());
  }
}

function retryButton() {
  return el("button", {
    class: "small", onclick: () => {
      $("doneMsg").replaceChildren(el("span", { class: "spinner" }), " Preparing your feedback…");
      requestFeedback();
    },
  }, "Try again");
}

const ACHIEVED = { yes: "✓ Done", partly: "◐ Partly", no: "✗ Not yet" };

function renderFeedback(r) {
  const fb = r.feedback;
  if (!fb) {
    $("doneMsg").replaceChildren(el("span", {}, (r.note || "Your conversation is saved. Your teacher will give you feedback.") + " "),
      (r.retryable || r.status === "evaluating") ? retryButton() : null);
    return;
  }
  $("doneMsg").textContent = "Here is a first round of feedback suggested by the AI. Your teacher decides the final mark.";
  const out = $("feedback");
  out.replaceChildren();
  if (fb.comment) out.append(el("div", { class: "card" }, el("h2", {}, "Comment"), el("p", {}, fb.comment)));
  if (fb.criteria) {
    const t = el("table", {}, el("tr", {}, el("th", {}, "Criterion"), el("th", {}, "Points"), el("th", {}, "Why")));
    for (const c of fb.criteria) t.append(el("tr", {}, el("td", {}, c.name), el("td", { class: "score" }, `${c.score}/${c.max}`), el("td", {}, c.justification)));
    t.append(el("tr", {}, el("td", {}, el("strong", {}, "Suggested total")), el("td", { class: "score" }, `${fb.total}/${fb.max}`), el("td", {})));
    out.append(el("div", { class: "card" }, el("h2", {}, "Rubric"), t));
  }
  if (fb.focusFunctions?.length || fb.focusGrammar?.length) {
    const card = el("div", { class: "card" }, el("h2", {}, "Today's focus"));
    if (fb.focusFunctions?.length) {
      card.append(el("ul", { class: "tight focus-list" }, ...fb.focusFunctions.map((f) =>
        el("li", {}, el("span", { class: `ach ${f.achieved}` }, ACHIEVED[f.achieved] || f.achieved), " ", el("strong", {}, f.label), f.evidence ? ` — ${f.evidence}` : ""))));
    }
    for (const g of fb.focusGrammar || []) {
      const block = el("div", { class: "focus-g" },
        el("h3", {}, `${g.label} `, el("span", { class: "muted" }, g.attempts ? `${g.correct}/${g.attempts} correct` : "not used")),
        g.comment ? el("p", {}, g.comment) : null);
      if (g.examples?.length) {
        block.append(el("ul", { class: "tight" }, ...g.examples.map((x) =>
          el("li", { lang: "fr" }, x.ok ? "✓ " : "✗ ", el("em", {}, x.quote), !x.ok && x.correction ? el("span", {}, " → ", el("strong", {}, x.correction)) : null))));
      }
      card.append(block);
    }
    out.append(card);
  }
  const lists = el("div", { class: "grid2" });
  if (fb.strengths?.length) lists.append(el("div", { class: "card" }, el("h3", {}, "Strengths"), el("ul", { class: "tight" }, ...fb.strengths.map((s) => el("li", {}, s)))));
  if (fb.improvements?.length) lists.append(el("div", { class: "card" }, el("h3", {}, "To work on"), el("ul", { class: "tight" }, ...fb.improvements.map((s) => el("li", {}, s)))));
  out.append(lists);
  if (fb.intercultural) out.append(el("div", { class: "card" }, el("h3", {}, "Politeness & culture"), el("p", {}, fb.intercultural)));
  if (fb.errors?.length) {
    const t = el("table", {}, el("tr", {}, el("th", {}, "You said"), el("th", {}, "Better"), el("th", {}, "Why")));
    for (const e of fb.errors) t.append(el("tr", {}, el("td", { lang: "fr" }, e.quote), el("td", { lang: "fr" }, el("strong", {}, e.correction)), el("td", {}, e.explanation)));
    out.append(el("div", { class: "card" }, el("h2", {}, "Corrections"), t));
  }
}

$("downloadBtn").addEventListener("click", () => {
  const a = st.activity;
  const lines = [`${a.title} (${a.level})`, `${$("name").value} — ${new Date().toLocaleString("en-GB")}`, ""];
  for (const m of st.transcript) {
    if (m.role === "ai") lines.push(`${a.persona?.name || "Partner"}: ${m.text}`);
    else if (m.role === "student") lines.push(`Me: ${m.text}`);
  }
  const blob = new Blob([lines.join("\n\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  el("a", { href: url, download: `conversation-${a.code}.txt` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

$("againBtn").addEventListener("click", async () => {
  st.sessionId = null; st.transcript = []; st.turns = 0; st.ended = false; st.pending = null; st.events = [];
  setError("convoError", "");
  $("interim").textContent = "";
  $("typeInput").value = "";
  $("consent").checked = false;
  show("brief");
  await renderBrief(st.activity);
});

// ---------------------------------------------------------------- resume after reload

(async function resume() {
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(STORE) || "null"); } catch { saved = null; }
  if (!saved?.id) return;
  try {
    const s = await api(`/api/sessions/${saved.id}`);
    st.sessionId = s.sessionId;
    st.activity = s.activity;
    st.code = s.activity.code;
    st.transcript = s.transcript;
    st.turns = s.turns;
    st.startMs = Date.now() - s.elapsedMin * 60000;
    $("name").value = s.studentName || "";
    const overTime = s.elapsedMin > s.activity.timeLimitMin + 4;
    if (s.status === "evaluated") {
      show("done");
      sessionStorage.removeItem(STORE);
      renderFeedback({ feedback: s.feedback, note: "Your conversation is saved." });
      return;
    }
    if (s.status !== "active" || overTime) {
      // Finished (or timed out) but no feedback yet: get it now.
      st.ended = true;
      show("done");
      $("doneMsg").replaceChildren(el("span", { class: "spinner" }), " Preparing your feedback…");
      await requestFeedback();
      return;
    }
    const box = $("joinError");
    box.className = "notice";
    box.replaceChildren(
      el("span", {}, `${s.studentName ? `${s.studentName}, you` : "You"} have a conversation in progress (“${s.activity.title}”). `),
      el("button", {
        class: "small primary",
        onclick: async () => {
          VoiceOut.unlock();
          box.classList.add("hidden");
          await initVoice(s.activity);
          await enterConversation();
          const last = [...s.transcript].reverse().find((m) => m.role === "ai");
          setExpression(s.expression || "neutral");
          setStatus("Conversation resumed. Your turn!");
          if (last) showSubtitle(last.text);
          if (wantsRecording(s.activity)) {
            // One recording per session: it is not restarted after a reload (see "whole-conversation recording").
            fetch(`/api/sessions/${s.sessionId}/recording/resumed`, { method: "POST" }).catch(() => {});
            const n = $("convoNotice");
            n.textContent = "The recording stopped when the page was reloaded: your teacher will hear the conversation up to that point, and read the rest.";
            n.classList.remove("hidden");
          }
          scheduleListen(800);
        },
      }, "Resume"),
      " ",
      el("button", { class: "small", onclick: () => { sessionStorage.removeItem(STORE); $("name").value = ""; box.classList.add("hidden"); } }, "Not me / start over"),
    );
    box.classList.remove("hidden");
  } catch {
    sessionStorage.removeItem(STORE);
  }
})();
