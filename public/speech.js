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
  const firefox = /Firefox\//.test(ua);
  const edge = /Edg\//.test(ua);
  const chrome = /Chrome\//.test(ua) && !edge && !/OPR\//.test(ua);
  const safari = /Safari\//.test(ua) && !chrome && !edge && !/CriOS|FxiOS/.test(ua);
  return { ios, android, firefox, edge, chrome, safari, mobile: ios || android };
}

// ---------------------------------------------------------------- voices

let voicesReady = null;
function loadVoices() {
  if (!support.synthesis) return Promise.resolve([]);
  if (voicesReady) return voicesReady;
  voicesReady = new Promise((resolve) => {
    const have = speechSynthesis.getVoices();
    if (have.length) return resolve(have);
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 2000);
  });
  return voicesReady;
}

function scoreVoice(v) {
  const lang = (v.lang || "").toLowerCase().replace("_", "-");
  if (!lang.startsWith("fr")) return -1;
  let s = 10;
  if (lang === "fr-fr") s += 5;
  else if (lang === "fr-ca") s += 3;
  const n = v.name.toLowerCase();
  if (/natural|neural|online|premium|enhanced|amélioré/.test(n)) s += 8;
  if (/google/.test(n)) s += 6;
  if (/amélie|amelie|thomas|audrey|aurélie|denise|henri|vivienne|remy|eloise|marie|paul/.test(n)) s += 2;
  if (/compact|eloquence|grandma|grandpa|jacques|rocko|shelley|flo|reed|sandy/.test(n)) s -= 6; // novelty voices
  if (v.localService === false) s += 1;
  return s;
}

export async function frenchVoices() {
  const voices = await loadVoices();
  return voices.filter((v) => scoreVoice(v) >= 0).sort((a, b) => scoreVoice(b) - scoreVoice(a));
}

// Splits long text into sentence-sized chunks: Chrome cuts utterances after ~15 s.
function chunks(text) {
  const parts = text.match(/[^.!?…]+[.!?…]+["»]?\s*|[^.!?…]+$/g) || [text];
  const out = [];
  for (const p of parts) {
    const t = p.trim();
    if (!t) continue;
    if (out.length && (out[out.length - 1].length + t.length) < 160) out[out.length - 1] += " " + t;
    else out.push(t);
  }
  return out;
}

export class Speaker {
  constructor() { this.voice = null; this.token = 0; this.speaking = false; }

  async init(preferredName) {
    const list = await frenchVoices();
    this.voice = list.find((v) => v.name === preferredName) || list[0] || null;
    return this.voice;
  }

  stop() {
    this.token++;
    this.speaking = false;
    if (support.synthesis) speechSynthesis.cancel();
  }

  // Resolves when finished (or stopped). Never rejects.
  async speak(text, rate = 1) {
    if (!support.synthesis || !text) return;
    this.stop();
    const my = ++this.token;
    this.speaking = true;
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
        const guard = setTimeout(finish, 4000 + (part.length * 120) / Math.max(rate, 0.5));
        u.onend = finish;
        u.onerror = finish;
        speechSynthesis.speak(u);
        // Chrome sometimes stays paused after a tab switch.
        if (speechSynthesis.paused) speechSynthesis.resume();
      });
    }
    if (my === this.token) this.speaking = false;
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

// ---------------------------------------------------------------- recognition

// Push-to-talk: start() when the student taps, stop() when they tap again.
// Resolves stop() with { text, confidence, alternatives, audio }.
export class Listener {
  constructor({ onInterim, onError, onState } = {}) {
    this.onInterim = onInterim || (() => {});
    this.onError = onError || (() => {});
    this.onState = onState || (() => {});
    this.active = false;
    this.rec = null;
    this.finals = [];
    this.recorder = null;
    this.audioChunks = [];
  }

  async start({ record = false } = {}) {
    if (!SR) throw new Error("no-recognition");
    if (this.active) return;
    this.active = true;
    this.finals = [];
    this.interim = "";
    this.audioChunks = [];
    this.recorder = null;
    this.startedAt = Date.now();

    if (record && support.recorder) {
      try {
        const stream = await getMic();
        const mime = pickMime();
        this.recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
        this.recorder.ondataavailable = (e) => { if (e.data && e.data.size) this.audioChunks.push(e.data); };
        this.recorder.start(1000);
      } catch (e) {
        console.warn("recording unavailable", e);
        this.recorder = null;
      }
    }
    this._startRecognition();
    this.onState("listening");
  }

  _startRecognition() {
    const rec = new SR();
    this.rec = rec;
    rec.lang = "fr-FR";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const alts = Array.from(r).map((a) => a.transcript.trim());
          this.finals.push({ text: r[0].transcript.trim(), confidence: r[0].confidence, alts });
        } else {
          interim += r[0].transcript;
        }
      }
      this.interim = interim;
      this.onInterim(this.currentText());
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return; // handled by onend
      this.lastError = e.error;
      if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture" || e.error === "network" || e.error === "language-not-supported") {
        this.active = false;
        this.onError(e.error);
      }
    };
    rec.onend = () => {
      // Browsers stop recognition after a pause; keep listening until the student taps "send".
      if (this.rec === rec && this.active) {
        if (this.interim) { this.finals.push({ text: this.interim.trim(), confidence: 0, alts: [] }); this.interim = ""; }
        if (Date.now() - this.startedAt < 5 * 60 * 1000) {
          try { this._startRecognition(); } catch { /* ignore */ }
        }
      } else if (this._resolveStop) {
        this._resolveStop();
      }
    };
    try {
      rec.start();
    } catch (e) {
      this.active = false;
      this.onError("start-failed");
    }
  }

  currentText() {
    return [...this.finals.map((f) => f.text), this.interim].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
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
        setTimeout(resolve, 1500); // last results normally arrive well before this
      });
      this._resolveStop = null;
    }
    this.rec = null;
    let audio = null;
    if (this.recorder) {
      const r = this.recorder;
      await new Promise((resolve) => {
        r.onstop = resolve;
        try { r.stop(); } catch { resolve(); }
        setTimeout(resolve, 1500);
      });
      if (!discard && this.audioChunks.length) audio = new Blob(this.audioChunks, { type: r.mimeType || "audio/webm" });
      this.recorder = null;
    }
    if (discard) return null;
    if (this.interim) { this.finals.push({ text: this.interim.trim(), confidence: 0, alts: [] }); this.interim = ""; }
    const text = this.finals.map((f) => f.text).join(" ").replace(/\s+/g, " ").trim();
    const conf = this.finals.filter((f) => f.confidence > 0);
    const confidence = conf.length ? conf.reduce((s, f) => s + f.confidence, 0) / conf.length : null;
    const alternatives = this.finals.length === 1 ? this.finals[0].alts.slice(1) : [];
    return { text, confidence, alternatives, audio };
  }
}
