// Voice output and lip-sync for the AI partner.
//
//   const voice = new VoiceOut({ engine, sessionId, avatar, live, persona });
//   await voice.init();
//   button.onclick = () => { VoiceOut.unlock(); ... };   // from a user gesture (iOS needs it)
//   await voice.speak("Bonjour ! Qu'est-ce que je vous sers ?", 1);
//
// Engines:
//   "elevenlabs": POST /api/sessions/{id}/tts with the exact line (the server only voices lines it sent) → MP3,
//                 played through WebAudio; an AnalyserNode drives avatar.setMouth(open, round), delayed by the
//                 output latency so the lips match what is heard (Bluetooth). Any failure falls back to browser TTS.
//   "browser":    Speaker-style speechSynthesis with a French voice matching the persona's gender, and a
//                 synthetic syllable-rhythm lip-sync (resynced on word-boundary events when available).
//   "photoreal":  delegates to the LiveAvatar controller (live.speak / live.interrupt).
// speak() never rejects.

import { Speaker, support, frenchVoices, unlockAudio, chunks, browserInfo } from "/speech.js";

const reduceMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (f) => setTimeout(() => f(now()), 16);
const caf = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : clearTimeout;
// Frame-rate independent smoothing: coefficient k is "per 60 Hz frame".
const ease = (k, dt) => 1 - Math.pow(1 - k, Math.min(4, Math.max(0.25, dt * 60)));

// ---------------------------------------------------------------- audio context (shared)

let ctx = null;
function audioContext() {
  if (ctx && ctx.state !== "closed") return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try { ctx = new AC({ latencyHint: "interactive" }); } catch { try { ctx = new AC(); } catch { ctx = null; } }
  return ctx;
}

// iOS: Web Audio is muted by the ring/silent switch unless the page's audio session is "playback" (Safari 16.4+).
// Set only while realistic audio plays, then back to "auto", so microphone capture is not affected.
function playbackSession(on) {
  try {
    const s = navigator.audioSession;
    if (!s) return;
    if (on && s.type === "auto") s.type = "playback";
    else if (!on && s.type === "playback") s.type = "auto";
  } catch { /* ignore */ }
}

// Unlocks WebAudio on the first user gesture anywhere on the page (iOS/Chrome autoplay rules), in case the app
// forgot to call VoiceOut.unlock() from its own click handler.
function unlockContextNow() {
  const c = audioContext();
  if (!c) return;
  try {
    if (c.state !== "running") c.resume().catch(() => {});
    const s = c.createBufferSource();
    s.buffer = c.createBuffer(1, 1, 22050);
    s.connect(c.destination);
    s.start(0);
  } catch { /* ignore */ }
}
if (typeof document !== "undefined") {
  const gesture = () => {
    unlockContextNow();
    if (ctx && ctx.state === "running") for (const t of ["touchend", "click", "keydown"]) document.removeEventListener(t, gesture, true);
  };
  for (const t of ["touchend", "click", "keydown"]) document.addEventListener(t, gesture, true);
}

// ---------------------------------------------------------------- recording tap (whole-conversation recorder)

// The partner's realistic voice can also be fed to a recorder. setRecordingTap(fn) registers fn(source), called
// each time a line starts playing, with source = the AudioNode carrying the line (in voiceAudioContext()), or the
// HTMLAudioElement when WebAudio is unavailable. The node is disconnected when the line ends, which also detaches
// anything the tap connected to it. Browser speechSynthesis cannot be captured: no call is made for it.
let recordingTap = null;
export function setRecordingTap(fn) { recordingTap = typeof fn === "function" ? fn : null; }
/** The AudioContext realistic voices play in (created on demand); give it to the recorder so no bridging is needed. */
export function voiceAudioContext() { return audioContext(); }
function feedTap(source) {
  if (!recordingTap || !source) return;
  try { recordingTap(source); } catch (e) { console.error(e); }
}

async function ensureRunning(c, waitMs = 400) {
  if (!c) return false;
  if (c.state === "running") return true;
  try { await Promise.race([c.resume(), new Promise((r) => setTimeout(r, waitMs))]); } catch { /* ignore */ }
  return c.state === "running";
}

// ---------------------------------------------------------------- browser voice choice

const FEMALE = /\b(am[ée]lie|audrey|aur[ée]lie|denise|vivienne|eloise|[ée]lo[ïi]se|marie|julie|c[ée]line|hortense|sylvie|brigitte|jos[ée]phine|ariane|charline|coralie|yvette|chantal|virginie|c[ée]leste|jacqueline|l[ée]a|manon|caroline|claire|sophie|nathalie|isabelle|ga[ëe]lle|natacha|sylvie|female|femme|woman|google fran[çc]ais)\b/i;
const MALE = /\b(thomas|daniel|henri|r[ée]my|remy|paul|nicolas|antoine|jean|claude|alain|guillaume|mathieu|j[ée]r[ôo]me|fabrice|yves|louis|maurice|jules|f[ée]lix|gilles|lucien|olivier|pierre|vincent|antoine|alexandre|male|homme|man)\b/i;
const VARIETY_LANG = { quebec: "fr-ca", belgique: "fr-be", suisse: "fr-ch" };

export function voiceGender(v) {
  const n = (v?.name || "").normalize("NFC");
  if (/\bfemale\b|\bfemme\b/i.test(n)) return "female";
  if (/\bmale\b|\bhomme\b/i.test(n)) return "male";
  if (FEMALE.test(n)) return "female";
  if (MALE.test(n)) return "male";
  return "";
}

// Best French voice for a persona from an already-sorted list (frenchVoices() order = quality).
export function pickBrowserVoice(voices, persona) {
  if (!voices?.length) return null;
  const want = persona?.gender === "male" ? "male" : persona?.gender === "female" ? "female" : "";
  const lang = VARIETY_LANG[persona?.variety] || "";
  let best = null, bestScore = -Infinity;
  voices.forEach((v, i) => {
    let s = -i; // keep quality order as tie-breaker
    const g = voiceGender(v);
    if (want && g === want) s += 100;
    else if (want && g && g !== want) s -= 100;
    if (lang && (v.lang || "").toLowerCase().replace("_", "-") === lang) s += 30;
    if (s > bestScore) { bestScore = s; best = v; }
  });
  return best;
}

// ---------------------------------------------------------------- synthetic lip-sync timeline

const VOWELS = "aeiouyàâäéèêëîïôöùûüœæ";
const VOWEL_GROUP = new RegExp(`[${VOWELS}]+`, "gi");

// French syllable estimate: vowel groups, minus a mute final -e / -es / -ent (verbs) when the word has another vowel.
export function countSyllables(word) {
  const digits = word.replace(/[^0-9]/g, "");
  if (digits) return Math.max(1, Math.round(digits.length * 1.7)); // "2" deux, "50" cinquante, "1998" mille neuf cent…
  const w = word.toLowerCase().replace(/[^a-zàâäéèêëîïôöùûüœæç'-]/g, "");
  if (!w) return 0;
  let groups = (w.match(VOWEL_GROUP) || []).length;
  if (groups > 1 && /[^aeiouyàâäéèêëîïôöùûüœæ](e|es|ent)$/.test(w) && !/(ée|ées|ient)$/.test(w)) groups--;
  return Math.max(1, groups);
}

function vowelShape(chunk) {
  // openness and roundness of the main vowel in a syllable
  const c = chunk.toLowerCase();
  if (/ou|[oôuûü]|au|eau/.test(c)) return { amp: 0.62, round: 0.85 };
  if (/[aàâä]/.test(c)) return { amp: 0.92, round: 0.1 };
  if (/[iîïy]/.test(c)) return { amp: 0.45, round: 0 };
  if (/[éèêë]|ai|ei/.test(c)) return { amp: 0.65, round: 0.05 };
  return { amp: 0.55, round: 0.35 }; // e, eu, œ
}

// Builds a schedule of mouth pulses: [{ t, dur, amp, round }] in seconds, plus word starts by char index.
export function buildTimeline(text, rate = 1, rand = Math.random) {
  const r = Math.min(2, Math.max(0.4, Number(rate) || 1));
  const syl = 0.19 / r;              // ~5.3 syllables/s at rate 1 (typical French TTS)
  const pulses = [], words = [];
  let t = 0.05;
  const re = /([^\s.,;:!?…«»"()—–-]+(?:['’-][^\s.,;:!?…«»"()—–-]+)*)|([.!?…]+)|([,;:—–()]+)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) {
      const word = m[1];
      words.push({ index: m.index, t });
      const parts = word.toLowerCase().match(VOWEL_GROUP) || [word];
      const n = countSyllables(word) || 1;
      for (let i = 0; i < n; i++) {
        const shape = vowelShape(parts[Math.min(i, parts.length - 1)] || "");
        const jitter = 0.85 + rand() * 0.3;
        const dur = syl * jitter;
        pulses.push({ t, dur, amp: clamp01(shape.amp * (0.85 + rand() * 0.25)), round: shape.round });
        t += dur;
      }
      t += 0.025 / r; // tiny gap between words
    } else if (m[2]) {
      t += 0.42 / r;
    } else if (m[3]) {
      t += 0.22 / r;
    }
  }
  return { pulses, words, duration: t + 0.05 };
}

// Mouth opening at time s (seconds) in a timeline; returns { open, round }.
export function sampleTimeline(tl, s) {
  const p = tl.pulses;
  // binary search for the last pulse starting before s
  let lo = 0, hi = p.length - 1, k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (p[mid].t <= s) { k = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (k < 0) return { open: 0, round: 0 };
  const q = p[k];
  const ph = (s - q.t) / q.dur;
  if (ph > 1) return { open: 0, round: q.round };
  // fast attack, softer release; never fully closed in the middle of a word
  const shape = ph < 0.35 ? Math.sin((ph / 0.35) * Math.PI / 2) : Math.cos(((ph - 0.35) / 0.65) * Math.PI / 2);
  return { open: 0.06 + (q.amp - 0.06) * Math.max(0, shape), round: q.round };
}

// ---------------------------------------------------------------- speaker with boundary events

// Same behaviour as Speaker.speak (sentence chunks, iOS/Chrome safety nets) but reports
// chunk starts and word boundaries so the lip-sync can follow the real speech.
class TrackingSpeaker extends Speaker {
  async speakTracked(text, rate = 1, { onChunk, onStart, onBoundary, onChunkEnd } = {}) {
    if (!support.synthesis || !text) return;
    this.stop();
    const my = ++this.token;
    this.speaking = true;
    // Chrome desktop stops long utterances after ~15 s; pause/resume keeps it going (same as Speaker).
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
        let settled = false, started = false, real = false;
        const finish = () => {
          if (settled) return;
          settled = true; clearTimeout(guard); clearTimeout(startGuard);
          if (my === this.token) onChunkEnd?.(part);
          resolve();
        };
        const begin = (isReal) => {
          if (my !== this.token || settled) return;
          if (!started) { started = true; real = isReal; onChunk?.(part, rate); return; }
          // the animation was started by the guard: re-anchor it on the real start
          if (isReal && !real) { real = true; onStart?.(part); }
        };
        const guard = setTimeout(finish, 4000 + (part.length * 120) / Math.max(rate, 0.5));
        // Some engines never fire onstart: start the animation anyway after a short delay.
        const startGuard = setTimeout(() => begin(false), 350);
        u.onstart = () => begin(true);
        u.onboundary = (e) => {
          begin(true);
          if (my === this.token && (e.name === "word" || e.name == null)) onBoundary?.(part, e.charIndex, e.elapsedTime);
        };
        u.onend = finish;
        u.onerror = finish;
        speechSynthesis.speak(u);
        if (speechSynthesis.paused) speechSynthesis.resume();
      });
    }
    if (my === this.token) { this.speaking = false; clearInterval(this._keepAlive); }
  }
}

// ---------------------------------------------------------------- VoiceOut

export class VoiceOut {
  /**
   * @param {{ engine?: "browser"|"elevenlabs"|"photoreal", sessionId?: string, avatar?: any, live?: any, persona?: any,
   *           browserVoice?: string, ttsUrl?: string, headers?: object, extraBody?: object }} opts
   *   browserVoice: name of a speechSynthesis voice to force (e.g. the student's own choice).
   *   ttsUrl/headers/extraBody: override the TTS endpoint (used by previewVoice for the teacher).
   */
  constructor({ engine = "browser", sessionId = "", avatar = null, live = null, persona = null,
    browserVoice = "", ttsUrl = "", headers = null, extraBody = null } = {}) {
    this.engine = ["browser", "elevenlabs", "photoreal"].includes(engine) ? engine : "browser";
    this.sessionId = sessionId;
    this.avatar = avatar;
    this.live = live;
    this.persona = persona || {};
    this.browserVoice = browserVoice;
    this.ttsUrl = ttsUrl || (sessionId ? `/api/sessions/${encodeURIComponent(sessionId)}/tts` : "");
    this.headers = headers || {};
    this.extraBody = extraBody || null;
    this.speaker = new TrackingSpeaker();
    this._token = 0;
    this._speaking = false;
    this._raf = 0;
    this._abortPlay = null; // ends the current audio playback (stops it, frees nodes and object URLs)
    this._stateTimer = 0;
    this._stateShown = false;
    this._cancelFetch = null;
    this._finish = null;   // resolves the current line early on stop()
    this._elevenOff = false; // set after a configuration error so we stop retrying
    this._inited = null;
    this.lastError = null;  // last ElevenLabs/live failure (for diagnostics)
  }

  // Call from a click/tap handler before the first speak(): unlocks WebAudio and speechSynthesis (iOS Safari).
  static unlock() {
    unlockContextNow();
    try { unlockAudio(); } catch { /* ignore */ }
  }

  async init() {
    if (!this._inited) {
      this._inited = (async () => {
        if (!support.synthesis) return;
        const voices = await frenchVoices();
        const forced = this.browserVoice && voices.find((v) => v.name === this.browserVoice);
        this.speaker.voice = forced || pickBrowserVoice(voices, this.persona) || null;
      })().catch(() => {});
    }
    return this._inited;
  }

  get speaking() { return this._speaking; }
  get browserVoiceName() { return this.speaker.voice?.name || ""; }

  setPersona(persona) {
    this.persona = persona || {};
    this._inited = null;
    return this.init();
  }

  stop() {
    this._token++;
    try { this._cancelFetch?.(); } catch { /* ignore */ }
    this._stopAudio();
    try { this.speaker.stop(); } catch { /* ignore */ }
    if (this.engine === "photoreal" && this.live && this._speaking) {
      try { this.live.interrupt(); } catch { /* ignore */ }
    }
    this._endLine();
    const f = this._finish; this._finish = null; f?.();
  }

  // Resolves when finished or stopped. Never rejects.
  async speak(text, rate = 1) {
    // The server voices only the exact lines it produced, so the original string is what we send to it.
    const raw = typeof text === "string" ? text.trim() : "";
    text = raw.replace(/\s+/g, " ");
    this.stop();
    if (!text) return;
    rate = Number.isFinite(Number(rate)) && Number(rate) > 0 ? Number(rate) : 1;
    const my = this._token;
    this._speaking = true;
    // The avatar looks "speaking" when sound starts (_soundStarted), or after a short wait at the latest,
    // so it keeps its thinking pose while realistic audio is being fetched.
    this._stateTimer = setTimeout(() => this._soundStarted(my), this.engine === "browser" ? 0 : 900);
    try {
      await new Promise((resolve) => {
        this._finish = resolve;
        Promise.resolve().then(() => this._run(text, rate, my, raw)).catch(() => {}).finally(resolve);
      });
    } finally {
      if (my === this._token) { this._finish = null; this._endLine(); }
    }
  }

  // ------------------------------------------------------------ internals

  async _run(text, rate, my, raw) {
    if (this.engine === "photoreal" && this.live && !this.live.ended) {
      this._soundStarted(my);
      try { await this.live.speak(text); return; } catch (e) { this.lastError = e; }
      if (my !== this._token) return;
      // the live avatar failed: fall back to the browser voice so the line is still heard
    }
    if (this.engine === "elevenlabs" && this.ttsUrl && !this._elevenOff) {
      if (await this._speakEleven(raw || text, rate, my)) return;
      if (my !== this._token) return;
    }
    await this._speakBrowser(text, rate, my);
  }

  _state(s) { try { this.avatar?.setState?.(s); } catch { /* ignore */ } }
  _soundStarted(my) {
    clearTimeout(this._stateTimer); this._stateTimer = 0;
    if (my === this._token && this._speaking && !this._stateShown) { this._stateShown = true; this._state("speaking"); }
  }
  _mouth(open, round) { try { this.avatar?.setMouth?.(open, round); } catch { /* ignore */ } }

  _endLine() {
    if (this._raf) { caf(this._raf); this._raf = 0; }
    clearTimeout(this._stateTimer); this._stateTimer = 0;
    if (this._speaking) {
      this._speaking = false;
      this._mouth(0);
      // idle only if we had switched to speaking: otherwise leave the app's own state (e.g. thinking) alone
      if (this._stateShown) this._state("idle");
    }
    this._stateShown = false;
  }

  _stopAudio() {
    const a = this._abortPlay;
    this._abortPlay = null;
    try { a?.(); } catch { /* ignore */ }
  }

  // ---------- ElevenLabs

  async _fetchAudio(text, rate, my) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const cancel = this._cancelFetch = () => ctrl.abort();
    try {
      const res = await fetch(this.ttsUrl, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.headers },
        body: JSON.stringify({ text, rate, ...(this.extraBody || {}) }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const e = new Error(`Voice request failed (${res.status})`);
        e.status = res.status;
        try { const j = await res.json(); e.message = j.error || e.message; e.code = j.code; } catch { /* ignore */ }
        throw e;
      }
      const blob = await res.blob();
      if (!blob.size) throw new Error("The voice service returned no audio.");
      return blob;
    } finally {
      clearTimeout(timer);
      if (this._cancelFetch === cancel) this._cancelFetch = null;
    }
  }

  // Returns true when the line was played (or stopped), false to fall back to the browser voice.
  async _speakEleven(text, rate, my) {
    try {
      const blob = await this._fetchAudio(text, rate, my);
      if (my !== this._token) return true;
      await this._playBlob(blob, text, rate, my);
      return true;
    } catch (e) {
      if (my !== this._token) return true;
      this.lastError = e;
      // Configuration, credit or per-conversation limits will not fix themselves: stop asking for this VoiceOut.
      if (e && ([401, 403, 503].includes(e.status) || ["not_configured", "tts_auth", "tts_quota", "tts_cap", "daily_cap"].includes(e.code))) this._elevenOff = true;
      this._stopMeter();
      return false;
    }
  }

  async _playBlob(blob, text, rate, my) {
    const c = audioContext();
    const running = await ensureRunning(c);
    if (my !== this._token) return;
    playbackSession(true);
    try {
      return await this._playDecodedOrElement(c, running, blob, text, rate, my);
    } finally {
      playbackSession(false);
    }
  }

  async _playDecodedOrElement(c, running, blob, text, rate, my) {
    if (c && running) {
      let buffer = null;
      try {
        const bytes = await blob.arrayBuffer();
        buffer = await new Promise((res, rej) => {
          const p = c.decodeAudioData(bytes, res, rej); // callback form for old Safari
          if (p && typeof p.then === "function") p.then(res, rej);
        });
      } catch { buffer = null; }
      if (my !== this._token) return;
      if (buffer) return this._playBuffer(c, buffer, my);
    }
    return this._playElement(c && running ? c : null, blob, text, rate, my);
  }

  _makeAnalyser(c) {
    const an = c.createAnalyser();
    an.fftSize = 1024;
    an.smoothingTimeConstant = 0.2;
    return an;
  }

  _playBuffer(c, buffer, my) {
    return new Promise((resolve, reject) => {
      const src = c.createBufferSource();
      src.buffer = buffer;
      const an = this._makeAnalyser(c);
      src.connect(an);
      an.connect(c.destination);
      let done = false, safety = 0;
      const end = (stopNow) => {
        if (done) return;
        done = true;
        clearTimeout(safety);
        src.onended = null;
        if (stopNow) { try { src.stop(); } catch { /* not started */ } }
        try { src.disconnect(); an.disconnect(); } catch { /* ignore */ }
        if (this._abortPlay === abort) this._abortPlay = null;
        this._stopMeter();
        resolve();
      };
      const abort = () => end(true);
      this._abortPlay = abort;
      src.onended = () => end(false);
      try { src.start(); } catch (e) { done = true; try { src.disconnect(); an.disconnect(); } catch { /* ignore */ } this._abortPlay = null; reject(e); return; }
      this._soundStarted(my);
      feedTap(an);
      this._startMeter(an, c, my);
      // safety: never hang much longer than the audio (e.g. context suspended by a phone call)
      safety = setTimeout(() => end(true), (buffer.duration + 2) * 1000);
    });
  }

  _playElement(c, blob, text, rate, my) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio();
      audio.preload = "auto";
      audio.setAttribute("playsinline", "");
      let an = null, node = null, done = false, safety = 0;
      if (c) {
        try {
          // one MediaElementSource per (new) audio element; disconnected in finish()
          node = c.createMediaElementSource(audio);
          an = this._makeAnalyser(c);
          node.connect(an);
          an.connect(c.destination);
        } catch { an = null; node = null; }
      }
      const finish = (err) => {
        if (done) return;
        done = true;
        clearTimeout(safety);
        audio.onended = audio.onerror = audio.onloadedmetadata = null;
        try { audio.pause(); audio.removeAttribute("src"); audio.load(); } catch { /* ignore */ }
        try { node?.disconnect(); an?.disconnect(); } catch { /* ignore */ }
        URL.revokeObjectURL(url);
        if (this._abortPlay === abort) this._abortPlay = null;
        this._stopMeter();
        if (err) reject(err); else resolve();
      };
      const abort = () => finish();
      this._abortPlay = abort;
      audio.onended = () => finish();
      audio.onerror = () => finish(new Error("Audio playback failed."));
      audio.onloadedmetadata = () => {
        clearTimeout(safety);
        const d = Number.isFinite(audio.duration) ? audio.duration : 60;
        safety = setTimeout(() => finish(), (d / (audio.playbackRate || 1) + 3) * 1000);
      };
      safety = setTimeout(() => finish(), 90000);
      audio.src = url;
      audio.play().then(() => {
        if (done || my !== this._token) return;
        this._soundStarted(my);
        feedTap(an || audio);
        if (an) this._startMeter(an, c, my);
        else { const tl = buildTimeline(text, rate); this._startSynthetic(my, () => audio.currentTime, () => tl); }
      }, (e) => finish(e || new Error("Audio playback was blocked.")));
    });
  }

  _startMeter(an, c, my) {
    const data = new Float32Array(an.fftSize);
    const freq = new Uint8Array(an.frequencyBinCount);
    const binHz = c.sampleRate / an.fftSize;
    const gentle = !!reduceMotion?.matches;
    // The analyser sees samples before they reach the speakers: delay the mouth by the output latency.
    const lagMs = Math.min(300, Math.max(0, ((Number(c.outputLatency) || 0) + (Number(c.baseLatency) || 0)) * 1000));
    const queue = [];
    let level = 0, round = 0.3, peak = 0.12, last = now();
    const tick = () => {
      if (my !== this._token) return;
      const t = now(), dt = (t - last) / 1000; last = t;
      an.getFloatTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / data.length);
      peak = Math.max(rms, peak * Math.pow(0.995, dt * 60), 0.06); // adaptive loudness reference
      const gate = rms < 0.012 ? 0 : rms;                            // silence → closed
      const target = clamp01(Math.pow(gate / peak, 0.75) * 1.05);
      level += (target - level) * ease(target > level ? 0.55 : 0.22, dt); // attack / release
      // roundness from spectral centroid (low centroid ~ o/ou/u)
      an.getByteFrequencyData(freq);
      let num = 0, den = 0;
      for (let i = 2; i < freq.length && i * binHz < 5000; i++) { num += freq[i] * i * binHz; den += freq[i]; }
      if (den > 0 && gate) {
        const centroid = num / den;
        const r = clamp01((1700 - centroid) / 1100);
        round += (r - round) * ease(0.15, dt);
      }
      queue.push([t, level, round]);
      while (queue.length > 1 && queue[1][0] <= t - lagMs) queue.shift();
      const out = queue[0];
      this._mouth(gentle ? out[1] * 0.7 : out[1], out[2]);
      this._raf = raf(tick);
    };
    if (this._raf) caf(this._raf);
    this._raf = raf(tick);
  }

  _stopMeter() {
    if (this._raf) { caf(this._raf); this._raf = 0; }
    this._mouth(0);
  }

  // ---------- browser TTS + synthetic lip-sync

  async _speakBrowser(text, rate, my) {
    await this.init();
    if (my !== this._token) return;
    if (!support.synthesis) {
      // No speech at all: still animate so the avatar does not look frozen while the text shows.
      await this._animateOnly(text, rate, my);
      return;
    }
    let chunkStart = 0, tl = null, chunkText = "";
    const onChunk = (part, r) => {
      this._soundStarted(my);
      chunkText = part;
      tl = buildTimeline(part, r);
      chunkStart = now();
      this._startSynthetic(my, () => (now() - chunkStart) / 1000, () => tl);
    };
    const onStart = (part) => { if (part === chunkText) chunkStart = now(); };
    const onBoundary = (part, charIndex) => {
      if (!tl || part !== chunkText || !Number.isFinite(charIndex)) return;
      // resync: the word at charIndex starts now
      let w = null;
      for (const x of tl.words) { if (x.index <= charIndex) w = x; else break; }
      if (w) chunkStart = now() - w.t * 1000;
    };
    const onChunkEnd = () => { tl = null; this._stopMeter(); };
    let started = false;
    const t0 = now();
    await this.speaker.speakTracked(text, rate, { onChunk: (...a) => { started = true; onChunk(...a); }, onStart, onBoundary, onChunkEnd });
    // Speech failed at once (no usable voice, blocked by the browser): animate anyway so the avatar
    // "says" the line that is shown as text.
    if (my === this._token && !started && now() - t0 < 300 && text.length > 3) await this._animateOnly(text, rate, my);
  }

  // Drives the mouth from a timeline; clock() returns seconds since the timeline start.
  _startSynthetic(my, clock, getTl) {
    const gentle = !!reduceMotion?.matches;
    let level = 0, round = 0, last = now();
    const tick = () => {
      if (my !== this._token) return;
      const tl = getTl();
      if (!tl) return;
      const t = now(), dt = (t - last) / 1000; last = t;
      let s = clock();
      let fade = 1;
      if (s > tl.duration && tl.duration > 1.2) {
        // Speech running longer than estimated: keep talking over the last ~second, fading out, and close the
        // mouth for good once well past the estimate (the engine's end event or safety timer ends the line).
        const over = s - tl.duration;
        fade = clamp01(1 - over / (0.6 * tl.duration + 1.5));
        s = tl.duration - 1.2 + (over % 1.2);
      }
      const v = fade > 0 ? sampleTimeline(tl, s) : { open: 0, round };
      const open = v.open * (fade < 1 ? 0.4 + 0.6 * fade : 1) * (fade > 0 ? 1 : 0);
      level += (open - level) * ease(open > level ? 0.6 : 0.35, dt);
      round += (v.round - round) * ease(0.25, dt);
      this._mouth(gentle ? level * 0.7 : level, round);
      this._raf = raf(tick);
    };
    if (this._raf) caf(this._raf);
    this._raf = raf(tick);
  }

  _animateOnly(text, rate, my) {
    const tl = buildTimeline(text, rate);
    const start = now();
    this._startSynthetic(my, () => (now() - start) / 1000, () => tl);
    return new Promise((resolve) => {
      const check = () => {
        if (my !== this._token || (now() - start) / 1000 >= tl.duration) { this._stopMeter(); resolve(); }
        else setTimeout(check, 100);
      };
      check();
    });
  }
}

// ---------------------------------------------------------------- teacher preview

let previewing = null;
/**
 * Plays a sample line with the given engine and persona (teacher editor). Stops any earlier preview.
 * For "elevenlabs", pass headers (the teacher's Authorization); ttsUrl defaults to "/api/teacher/tts"; the persona is
 * sent in the body so the server can pick its voice. Resolves { ok, engine, fellBack, voiceName, error }.
 */
export async function previewVoice({ engine = "browser", persona = null, text = "", rate = 1, avatar = null,
  ttsUrl = "/api/teacher/tts", headers = null } = {}) {
  previewing?.stop();
  const sample = text || defaultSample(persona);
  const v = new VoiceOut({
    engine: engine === "photoreal" ? "browser" : engine,
    avatar, persona, ttsUrl, headers,
    extraBody: { persona },
  });
  previewing = v;
  VoiceOut.unlock();
  await v.init();
  await v.speak(sample, rate);
  if (previewing === v) previewing = null;
  const fellBack = engine === "elevenlabs" && !!v.lastError;
  return { ok: !fellBack, engine, fellBack, voiceName: v.browserVoiceName, error: v.lastError ? String(v.lastError.message || v.lastError) : "" };
}

export function stopPreview() { previewing?.stop(); previewing = null; }

function defaultSample(persona) {
  const name = persona?.name ? `Je m'appelle ${persona.name}. ` : "";
  return `Bonjour ! ${name}Qu'est-ce que je peux faire pour vous aujourd'hui ?`;
}
