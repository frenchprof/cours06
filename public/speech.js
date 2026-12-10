// Browser speech helpers: French speech recognition (push-to-talk), French
// text-to-speech, and optional recording of each utterance.
// Works in Chrome, Edge and Safari (desktop and mobile). Firefox has no
// speech recognition: the page falls back to typing if the teacher allows it.

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

export const support = {
  recognition: !!SR,
  synthesis: "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined",
  recorder: typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia,
};

export function browserInfo() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const firefox = /Firefox\/|FxiOS/.test(ua);
  const edge = /Edg\/|EdgiOS/.test(ua);
  const brave = !!navigator.brave;
  const opera = /OPR\//.test(ua);
  const chrome = /Chrome\/|CriOS/.test(ua) && !edge && !opera && !brave;
  const safari = /Safari\//.test(ua) && !/Chrome\/|CriOS|FxiOS|EdgiOS|Edg\//.test(ua);
  return { ios, android, firefox, edge, chrome, safari, brave, opera, mobile: ios || android };
}

// ---------------------------------------------------------------- voices

let voicesReady = null;
function loadVoices() {
  if (!support.synthesis) return Promise.resolve([]);
  if (voicesReady) return voicesReady;
  const p = new Promise((resolve) => {
    const have = speechSynthesis.getVoices();
    if (have.length) return resolve(have);
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 5000);
  });
  voicesReady = p;
  // Don't cache an empty list: voices often arrive late on Android.
  p.then((v) => { if (!v.length && voicesReady === p) voicesReady = null; });
  return p;
}
if (support.synthesis) { try { speechSynthesis.getVoices(); } catch { /* start loading early */ } }

// Calls fn whenever the browser's voice list changes (voices may arrive late).
export function onVoicesChanged(fn) {
  if (!support.synthesis) return;
  speechSynthesis.addEventListener("voiceschanged", () => { voicesReady = null; fn(); });
}

const FEMALE = /amélie|amelie|audrey|aurélie|aurelie|denise|vivienne|eloise|éloïse|marie|julie|hortense|virginie|brigitte|céline|celine|chantal|sylvie|charlotte|léa|lea|female|femme|woman/;
const MALE = /thomas|henri|remy|rémy|paul|daniel|nicolas|jacques|antoine|claude|guillaume|jean|male|homme|man\b/;

export function voiceGender(v) {
  const n = (v?.name || "").toLowerCase();
  if (FEMALE.test(n)) return "female";
  if (MALE.test(n)) return "male";
  return "";
}

function scoreVoice(v, gender) {
  const lang = (v.lang || "").toLowerCase().replace("_", "-");
  if (!lang.startsWith("fr")) return -1;
  let s = 10;
  if (lang === "fr-fr") s += 5;
  else if (lang === "fr-ca") s += 3;
  const n = v.name.toLowerCase();
  if (/natural|neural|online|premium|enhanced|amélioré/.test(n)) s += 8;
  if (/google/.test(n)) s += 6;
  if (/compact|eloquence|grandma|grandpa|rocko|shelley|flo|reed|sandy/.test(n)) s -= 6; // novelty voices
  if (v.localService === false) s += 1;
  if (gender && voiceGender(v) === gender) s += 7;
  return s;
}

export async function frenchVoices(gender = "") {
  const voices = await loadVoices();
  return voices.filter((v) => scoreVoice(v) >= 0).sort((a, b) => scoreVoice(b, gender) - scoreVoice(a, gender));
}

// Splits text into chunks that Chrome can say without cutting off (~15 s limit):
// sentences first, then commas/semicolons, then word boundaries.
export function chunks(text, max = 140) {
  const sentences = text.match(/[^.!?…]+[.!?…]+["»]?\s*|[^.!?…]+$/g) || [text];
  const pieces = [];
  for (const s of sentences) {
    let t = s.trim();
    if (!t) continue;
    while (t.length > max) {
      let cut = -1;
      for (const re of [/[,;:—–]\s/g, /\s/g]) {
        let m;
        re.lastIndex = 0;
        while ((m = re.exec(t)) && m.index < max) cut = m.index + 1;
        if (cut > 30) break;
      }
      if (cut <= 0) cut = max;
      pieces.push(t.slice(0, cut).trim());
      t = t.slice(cut).trim();
    }
    if (t) pieces.push(t);
  }
  const out = [];
  for (const p of pieces) {
    if (out.length && out[out.length - 1].length + p.length < max) out[out.length - 1] += " " + p;
    else out.push(p);
  }
  return out;
}

export class Speaker {
  constructor() { this.voice = null; this.token = 0; this.speaking = false; this.onChunk = null; }

  // preferredName: a voice the student chose; gender: "female"|"male" to match the persona.
  async init(preferredName, gender = "") {
    const list = await frenchVoices(gender);
    this.voice = list.find((v) => v.name === preferredName) || list[0] || null;
    return this.voice;
  }

  stop() {
    this.token++;
    this.speaking = false;
    clearInterval(this._keepAlive);
    if (support.synthesis) speechSynthesis.cancel();
  }

  // Resolves when finished (or stopped). Never rejects.
  // onChunk(text, estimatedMs) is called as each chunk starts (used for lip-sync).
  async speak(text, rate = 1) {
    if (!support.synthesis || !text) return;
    this.stop();
    const my = ++this.token;
    this.speaking = true;
    // Chrome desktop stops long utterances after ~15 s; pause/resume keeps it going.
    const b = browserInfo();
    if ((b.chrome || b.edge) && !b.mobile) {
      this._keepAlive = setInterval(() => {
        if (speechSynthesis.speaking && !speechSynthesis.paused) { speechSynthesis.pause(); speechSynthesis.resume(); }
      }, 10000);
    }
    for (const part of chunks(text)) {
      if (my !== this.token) return;
      await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(part);
        u.lang = this.voice?.lang || "fr-FR";
        if (this.voice) u.voice = this.voice;
        u.rate = rate;
        let settled = false;
        const finish = () => { if (!settled) { settled = true; clearTimeout(guard); resolve(); } };
        // Safety net: some browsers never fire onend.
        const est = (part.length * 75) / Math.max(rate, 0.5);
        const guard = setTimeout(finish, 4000 + est * 1.6);
        u.onstart = () => { try { this.onChunk?.(part, est); } catch { /* ignore */ } };
        u.onend = finish;
        u.onerror = finish;
        speechSynthesis.speak(u);
        // Chrome sometimes stays paused after a tab switch.
        if (speechSynthesis.paused) speechSynthesis.resume();
      });
    }
    if (my === this.token) { this.speaking = false; clearInterval(this._keepAlive); }
  }
}

// Must be called from a click on iOS so later speech is allowed.
export function unlockAudio() {
  if (!support.synthesis) return;
  try {
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    speechSynthesis.speak(u);
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- microphone

let micStream = null;
export async function getMic() {
  if (micStream && micStream.getAudioTracks().some((t) => t.readyState === "live")) return micStream;
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  return micStream;
}
export function releaseMic() {
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  micStream = null;
}

function pickMime() {
  const c = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return c.find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
}

// Recording alongside recognition holds the mic twice, which fails on many phones.
export function canRecordWhileListening() {
  return support.recorder && !browserInfo().mobile;
}

const FATAL = new Set(["not-allowed", "service-not-allowed", "audio-capture", "network", "language-not-supported"]);
const MAX_LISTEN_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------- recognition

// Push-to-talk: start() when the student taps, stop() when they tap again.
// Resolves stop() with { text, confidence, alternatives, audio }.
// onError(code, partialText) is called on a fatal error, with what was heard so far.
export class Listener {
  constructor({ onInterim, onError, onState } = {}) {
    this.onInterim = onInterim || (() => {});
    this.onError = onError || (() => {});
    this.onState = onState || (() => {});
    this.active = false;
    this.rec = null;
    this.segments = []; // one entry per recognition instance: { text, confidence, alts }
    this.recorder = null;
    this.audioChunks = [];
  }

  async start({ record = false } = {}) {
    if (!SR) throw new Error("no-recognition");
    if (this.active) return;
    this.active = true;
    this.segments = [];
    this.audioChunks = [];
    this._killRecorder();
    this.startedAt = Date.now();
    const b = browserInfo();
    // Chrome on Android repeats earlier results in continuous mode; use one-shot mode and restart.
    this.continuous = !b.android;

    if (record && canRecordWhileListening()) {
      try {
        const stream = await getMic();
        if (!this.active) { releaseMic(); return; } // stopped while waiting for permission
        const mime = pickMime();
        const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
        const chunksArr = this.audioChunks = [];
        recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunksArr.push(e.data); };
        recorder.start(1000);
        this.recorder = recorder;
      } catch (e) {
        console.warn("recording unavailable", e);
        this.recorder = null;
        if (!this.active) return;
      }
    }
    this._startRecognition();
    this.onState("listening");
  }

  _killRecorder() {
    if (this.recorder) {
      const r = this.recorder;
      r.ondataavailable = null;
      try { if (r.state !== "inactive") r.stop(); } catch { /* ignore */ }
      this.recorder = null;
    }
  }

  _startRecognition() {
    const rec = new SR();
    this.rec = rec;
    const seg = { text: "", interim: "", confidence: 0, alts: [] };
    this.segments.push(seg);
    rec.lang = "fr-FR";
    rec.continuous = this.continuous;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.onresult = (e) => {
      if (rec !== this.rec) return;
      // Rebuild this instance's text from all its results (robust to browsers that resend them).
      const finals = [];
      let interim = "", confSum = 0, confN = 0, alts = [];
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        const t = r[0].transcript.trim();
        if (r.isFinal) {
          if (t && finals[finals.length - 1] !== t && !finals.some((f) => f.startsWith(t))) {
            // Drop an earlier final that this one repeats and extends.
            if (finals.length && t.startsWith(finals[finals.length - 1])) finals.pop();
            finals.push(t);
          }
          if (r[0].confidence > 0) { confSum += r[0].confidence; confN++; }
          alts = Array.from(r).map((a) => a.transcript.trim());
        } else interim += r[0].transcript;
      }
      seg.text = finals.join(" ");
      seg.interim = interim.trim();
      seg.confidence = confN ? confSum / confN : 0;
      seg.alts = alts;
      this.onInterim(this.currentText());
    };
    rec.onerror = (e) => {
      if (rec !== this.rec) return;
      if (e.error === "no-speech" || e.error === "aborted") return; // handled by onend
      this.lastError = e.error;
      if (FATAL.has(e.error)) {
        const partial = this.currentText();
        this.active = false;
        this._killRecorder();
        this.onState("idle");
        this.onError(e.error, partial);
      }
    };
    rec.onend = () => {
      if (seg.interim) { seg.text = (seg.text + " " + seg.interim).trim(); seg.interim = ""; }
      // Browsers stop recognition after a pause; keep listening until the student taps "send".
      if (this.rec === rec && this.active) {
        if (Date.now() - this.startedAt < MAX_LISTEN_MS) {
          try { this._startRecognition(); } catch { /* ignore */ }
        } else {
          this.onError("time-limit", this.currentText());
        }
      } else if (this._resolveStop) {
        this._resolveStop();
      }
    };
    try {
      rec.start();
    } catch {
      this.active = false;
      this._killRecorder();
      this.onError("start-failed", this.currentText());
    }
  }

  currentText() {
    return this.segments.map((s) => [s.text, s.interim].filter(Boolean).join(" ")).filter(Boolean)
      .join(" ").replace(/\s+/g, " ").trim();
  }

  async stop({ discard = false } = {}) {
    const wasActive = this.active;
    this.active = false;
    this.onState("idle");
    const rec = this.rec;
    if (rec && wasActive) {
      await new Promise((resolve) => {
        this._resolveStop = resolve;
        try { rec.stop(); } catch { resolve(); }
        setTimeout(resolve, 2500); // last results normally arrive well before this
      });
      this._resolveStop = null;
    }
    const text = this.currentText();
    this.rec = null;
    let audio = null;
    if (this.recorder) {
      const r = this.recorder;
      const chunksArr = this.audioChunks;
      await new Promise((resolve) => {
        r.onstop = resolve;
        try { r.stop(); } catch { resolve(); }
        setTimeout(resolve, 1500);
      });
      if (!discard && chunksArr.length) audio = new Blob(chunksArr, { type: r.mimeType || "audio/webm" });
      r.ondataavailable = null;
      this.recorder = null;
    }
    releaseMic();
    if (discard) return null;
    const conf = this.segments.filter((s) => s.confidence > 0);
    const confidence = conf.length ? conf.reduce((s, f) => s + f.confidence, 0) / conf.length : null;
    const withText = this.segments.filter((s) => s.text);
    const alternatives = withText.length === 1 ? withText[0].alts.slice(1).filter((a) => a && a !== withText[0].text) : [];
    return { text, confidence, alternatives, audio };
  }
}
