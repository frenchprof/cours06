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
// While something holds the mic (the whole-conversation recorder), releaseMic() keeps the stream open,
// so recognition can stop and start each turn without cutting the recording.
let micHolds = 0;
export function holdMic(on) { micHolds = Math.max(0, micHolds + (on ? 1 : -1)); }
export function releaseMic() {
  if (micHolds) return;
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

// ---------------------------------------------------------------- mic level (hands-free end of turn)

let levelCtx = null;
function levelContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!levelCtx || levelCtx.state === "closed") levelCtx = new AC();
  if (levelCtx.state === "suspended") levelCtx.resume().catch(() => {});
  return levelCtx;
}

// Watches the microphone level to tell whether the student is audibly speaking.
// The noise floor is calibrated over the first ~300 ms, then follows the room slowly.
// lastLoudAt is the last time the level was clearly above the floor.
export class MicLevel {
  constructor(stream) {
    const ctx = levelContext();
    if (!ctx) throw new Error("no-webaudio");
    this.ctx = ctx;
    this.src = ctx.createMediaStreamSource(stream);
    this.an = ctx.createAnalyser();
    this.an.fftSize = 1024;
    this.src.connect(this.an);
    this.buf = new Float32Array(this.an.fftSize);
    this.t0 = Date.now();
    this.cal = [];
    this.floor = null;
    this.level = 0;
    this.loud = false;
    this.lastLoudAt = 0;
    this.timer = setInterval(() => this.sample(), 50);
  }

  // True once calibrated and the audio graph is actually running.
  get ready() { return this.floor !== null && this.ctx.state === "running"; }

  sample() {
    if (this.ctx.state !== "running") return;
    this.an.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const rms = Math.sqrt(sum / this.buf.length);
    this.level = rms;
    const now = Date.now();
    if (this.floor === null) {
      this.cal.push(rms);
      if (now - this.t0 < 300) return;
      // A low percentile, so speech during calibration does not raise the floor much.
      const s = [...this.cal].sort((a, b) => a - b);
      this.floor = Math.max(0.0005, s[Math.floor(s.length * 0.2)] || 0);
    }
    const threshold = Math.max(this.floor * 3, this.floor + 0.008);
    this.loud = rms > threshold;
    if (this.loud) this.lastLoudAt = now;
    else this.floor += (rms - this.floor) * (rms < this.floor ? 0.1 : 0.01);
  }

  destroy() {
    clearInterval(this.timer);
    try { this.src.disconnect(); } catch { /* ignore */ }
  }
}

const FATAL = new Set(["not-allowed", "service-not-allowed", "audio-capture", "network", "language-not-supported"]);
const MAX_LISTEN_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------- recognition

// start() begins listening, stop() ends the turn (push-to-talk, or hands-free when the
// page decides the student has finished: see lastHeardAt, pendingInterim and meter).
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

  // record: keep an audio clip of the answer; meter: watch the mic level (computers only).
  async start({ record = false, meter = false } = {}) {
    if (!SR) throw new Error("no-recognition");
    // Each start/stop is a new run: a start waits for a stop still in progress (otherwise the old stop
    // would finish afterwards and kill the new recogniser), and gives up if stop() is called meanwhile.
    const run = this._run = (this._run || 0) + 1;
    if (this._stopping) {
      await this._stopping.catch(() => {});
      if (run !== this._run) return;
    }
    if (this.active) return;
    this.active = true;
    this.segments = [];
    this.audioChunks = [];
    this._killRecorder();
    this.startedAt = Date.now();
    this.lastHeardAt = 0; // last time the recognised text changed
    const b = browserInfo();
    // Chrome on Android repeats earlier results in continuous mode; use one-shot mode and restart.
    this.continuous = !b.android;

    if ((record || meter) && canRecordWhileListening()) {
      try {
        const stream = await getMic();
        if (!this.active) { releaseMic(); return; } // stopped while waiting for permission
        if (meter) {
          try { this.meter = new MicLevel(stream); } catch { this.meter = null; }
        }
        if (record) {
          const mime = pickMime();
          const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
          const chunksArr = this.audioChunks = [];
          recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunksArr.push(e.data); };
          recorder.start(1000);
          this.recorder = recorder;
        }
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
    this._killMeter();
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
      // Only new words count as activity (not the same words being finalised).
      const words = (x) => `${x.text} ${x.interim}`.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").trim();
      const before = words(seg);
      seg.text = finals.join(" ");
      seg.interim = interim.trim();
      if (words(seg) !== before) this.lastHeardAt = Date.now();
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
          this.active = false; // nothing is running any more: stop() need not wait for onend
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

  _killMeter() {
    if (this.meter) { this.meter.destroy(); this.meter = null; }
  }

  // True while the recogniser holds words it has not finalised yet (the student may be mid-word).
  get pendingInterim() { return this.segments.some((s) => s.interim); }

  currentText() {
    return this.segments.map((s) => [s.text, s.interim].filter(Boolean).join(" ")).filter(Boolean)
      .join(" ").replace(/\s+/g, " ").trim();
  }

  stop(opts) {
    this._run = (this._run || 0) + 1;
    const prev = this._stopping;
    const p = (async () => {
      if (prev) await prev.catch(() => {});
      return this._stop(opts);
    })();
    this._stopping = p;
    p.catch(() => {}).finally(() => { if (this._stopping === p) this._stopping = null; });
    return p;
  }

  async _stop({ discard = false } = {}) {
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
    this._killMeter();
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
