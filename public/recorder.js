// Whole-conversation recorder: one audio file of the entire conversation, for the teacher.
//
// ---------------------------------------------------------------- integration contract
//
//   import { ConversationRecorder } from "/recorder.js";
//   import { setRecordingTap, voiceAudioContext } from "/voice.js";
//
//   // Only when activity.recordConversation is true AND canRecordWhileListening() (speech.js) is true.
//   // On phones (canRecordWhileListening() false) recognition and MediaRecorder cannot share the mic: do not start it.
//   const rec = new ConversationRecorder({ sessionId, runId: crypto.randomUUID(), onError: (e) => console.warn(e), audioContext: voiceAudioContext() });
//   // runId: the server accepts one recorder run per session (the first run id it sees; others get 409
//   // "other_run"), so a page reload can never overwrite or corrupt the first run. student.js does not restart
//   // recording after a reload; it posts /recording/resumed so the teacher is told the rest was not recorded.
//   await rec.start(await getMic());          // the SAME stream as recognition / clip recording; never a second getUserMedia
//   setRecordingTap((src) => rec.addPartnerSource(src));        // realistic (ElevenLabs) voice lines, as they play
//   // photoreal avatar: connectLiveAvatar(el, info, { onAudioTrack: (stream) => rec.addPartnerSource(stream) })
//   //   (or rec.addPartnerSource(live.audioStream) once connected)
//   // browser speechSynthesis cannot be captured: partnerAudio stays "mic-only" (speakers are heard by the mic).
//
//   // Positions (all in ms since the recording started, from rec.elapsedMs()):
//   //  - when an AI line starts playing (opening = AI line 0, reply to turn N = AI line N, N = `turn` from /turn):
//   //      rec.markAiLine(index)  → POST /api/sessions/:id/recording/mark {ai: index, recStartMs}
//   //  - in the /turn POST body, add  recAt: { studentStartMs, studentEndMs, partnerStartMs }
//   //      studentStartMs/EndMs: when the student started/stopped speaking for this turn;
//   //      partnerStartMs: when playback of the AI line just before this turn started.
//   //    The server stores them on the transcript (student entry recStart/recEnd, previous AI entry recStart).
//   //    Any field may be omitted; values must be finite numbers in 0..14 400 000 (4 h).
//
//   await rec.stop();                          // at the end (before /finish if possible): flushes chunks, posts meta
//   addEventListener("pagehide", () => rec.flushOnPageHide());   // best effort if the tab is closed
//
// Everything fails soft: errors go to onError and the conversation continues; no method throws except start()
// (which rejects if recording cannot start at all; catch it and carry on without recording).
//
// Server API (src/worker.js):
//   POST /api/sessions/:id/recording?seq=N   raw chunk body, content-type audio/webm|audio/mp4[;codecs=…]
//        seq 0..9999, re-upload of the same seq replaces it; chunk ≤ 1.5 MB (R2) / 900 KB (D1); ≤ 40 MB per session;
//        403 if the activity does not record conversations; 409 once start + time limit + 15 min has passed.
//   POST /api/sessions/:id/recording/meta    {mime, partnerAudio: "mixed"|"mic-only", durationMs, closed?}
//        (closed: true from the page-close beacon; the recording then stays marked as possibly incomplete)
//   Partner sources and AI line marks given before start() has finished are kept and applied when it finishes.
//   A chunk that cannot be uploaded (network) is kept and retried until stop() gives up; the server reports
//   missing chunks to the teacher.
//   POST /api/sessions/:id/recording/mark    {ai, recStartMs}
//   POST /api/sessions/:id/recording/resumed (student resumed after a reload: flags the recording as partial)
//   chunk/meta/mark accept ?run=<id> (see runId above).

const RETRIES = 3;
const BACKOFF_MS = [1000, 3000, 8000];
const OFFLINE_WAIT_MS = 15000; // a chunk that still fails is kept and tried again after this (or when back online)
const STOP_WAIT_MS = 20000;
const KEEPALIVE_MAX = 60000; // fetch keepalive bodies are limited to 64 KB in total

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function pickRecordingMime() {
  if (typeof MediaRecorder === "undefined") return null;
  for (const t of ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"]) {
    try { if (MediaRecorder.isTypeSupported(t)) return t; } catch { /* ignore */ }
  }
  return "";
}

export class ConversationRecorder {
  /**
   * @param {{ sessionId: string, onError?: (e: Error) => void, timesliceMs?: number, bitsPerSecond?: number,
   *           audioContext?: AudioContext|null, apiBase?: string }} opts
   *   audioContext: pass voiceAudioContext() from voice.js so partner nodes connect directly (no bridging).
   */
  constructor({ sessionId, onError = null, timesliceMs = 10000, bitsPerSecond = 24000, audioContext = null, apiBase = "", runId = "" } = {}) {
    this.sessionId = sessionId;
    // One MediaRecorder run per session: the server keeps the first run id it sees and refuses others (409),
    // so a second run (e.g. after a page reload) can never overwrite or corrupt the first one.
    this.runId = String(runId || "").replace(/[^A-Za-z0-9-]/g, "").slice(0, 40);
    this._run = this.runId ? `run=${this.runId}` : "";
    this.onError = onError;
    this.timesliceMs = timesliceMs;
    this.bitsPerSecond = bitsPerSecond;
    this.base = `${apiBase}/api/sessions/${encodeURIComponent(sessionId || "")}/recording`;
    this._ctx = audioContext;
    this._ownCtx = false;
    this._dest = null;
    this._mic = null;
    this._rec = null;
    this._mime = "";
    this._seq = 0;
    this._queue = [];        // { seq, blob }
    this._pumping = null;
    this._t0 = null;
    this._stopped = false;
    this._uploadOff = false; // server refused for good (disabled, too late, full)
    this._partner = "mic-only";
    this._sources = [];      // nodes we created (kept alive, disconnected on stop)
    this._seen = new WeakSet();
    this._bridges = new WeakMap(); // foreign AudioContext -> MediaStreamAudioDestinationNode feeding ours
    this._marks = [];
    this._stopPromise = null;
    this._released = false;
    this._hiding = false;    // the page is closing: send chunks with keepalive straight away
    this._early = { sources: [], marks: [] }; // partner sources / AI line marks given before start() finished
    this.uploaded = 0;       // chunks confirmed by the server
  }

  static isSupported() {
    return typeof MediaRecorder !== "undefined" && !!(window.AudioContext || window.webkitAudioContext);
  }

  get mimeType() { return this._mime; }
  get partnerAudio() { return this._partner; }
  get recording() { return !!this._rec && this._rec.state === "recording"; }
  get marks() { return this._marks.slice(); }

  _err(e) {
    try { this.onError?.(e instanceof Error ? e : new Error(String(e))); } catch { /* ignore */ }
  }

  /** Starts recording the microphone stream (plus partner sources added later). Rejects if it cannot start. */
  async start(micStream) {
    if (this._rec) return;
    if (!ConversationRecorder.isSupported()) throw new Error("This browser cannot record the conversation.");
    if (!micStream || !micStream.getAudioTracks?.().length) throw new Error("No microphone stream to record.");
    if (!this._ctx || this._ctx.state === "closed") {
      const AC = window.AudioContext || window.webkitAudioContext;
      this._ctx = new AC();
      this._ownCtx = true;
    }
    const c = this._ctx;
    try { if (c.state !== "running") await Promise.race([c.resume(), sleep(1500)]); } catch { /* ignore */ }
    this._dest = c.createMediaStreamDestination();
    this._mic = c.createMediaStreamSource(micStream);
    this._mic.connect(this._dest); // never to c.destination (no echo)
    const mime = pickRecordingMime();
    const opts = { audioBitsPerSecond: this.bitsPerSecond };
    if (mime) opts.mimeType = mime;
    let rec;
    try { rec = new MediaRecorder(this._dest.stream, opts); } catch { rec = new MediaRecorder(this._dest.stream); }
    this._mime = rec.mimeType || mime || "audio/webm";
    rec.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      if (!this._mime && e.data.type) this._mime = e.data.type;
      const item = { seq: this._seq++, blob: e.data };
      // Page closing: an ordinary fetch would be cancelled, so the last chunk goes with keepalive.
      if (this._hiding && !this._uploadOff && item.blob.size <= KEEPALIVE_MAX) { this._sendKeepalive(item); return; }
      this._queue.push(item);
      this._pump();
    };
    rec.onerror = (e) => this._err(e?.error || new Error("Recording error."));
    this._rec = rec;
    await new Promise((resolve) => {
      let done = false;
      const go = () => { if (!done) { done = true; this._t0 = clock(); resolve(); } };
      rec.onstart = go;
      rec.start(this.timesliceMs);
      setTimeout(go, 500);
    });
    // Sources and marks that arrived while starting (e.g. the photoreal avatar's audio track).
    const early = this._early;
    this._early = { sources: [], marks: [] };
    for (const x of early.sources) this.addPartnerSource(x);
    for (const i of early.marks) this.markAiLine(i, 0); // the line began before the recording: at its start
  }

  /** Milliseconds since the recording started (0 before it starts). */
  elapsedMs() { return this._t0 === null ? 0 : Math.max(0, Math.round(clock() - this._t0)); }

  /** Stores a local mark (for the caller's own bookkeeping). Returns the position in ms. */
  mark(kind, extra = {}) {
    const at = this.elapsedMs();
    this._marks.push({ kind, at, ...extra });
    return at;
  }

  /** Tells the server that AI line `index` (0 = opening, N = reply to turn N) starts playing now. Never throws. */
  markAiLine(index, atMs = this.elapsedMs()) {
    if (this._t0 === null) { if (!this._stopped && !this._early.marks.includes(index)) this._early.marks.push(index); return; }
    if (this._uploadOff) return;
    this.mark("ai", { index });
    fetch(this._url("/mark"), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ai: index, recStartMs: atMs }), keepalive: true,
    }).catch(() => {});
  }

  /**
   * Adds the conversation partner's audio to the mix:
   *  - an AudioNode (from voice.js's tap; another AudioContext is bridged through a MediaStream),
   *  - a MediaStream (LiveAvatar remote audio),
   *  - an HTMLMediaElement (its srcObject stream, else captureStream(); createMediaElementSource only as a last
   *    resort, because it reroutes the element's sound through our context, which then also plays it).
   */
  addPartnerSource(x) {
    try {
      if (!x || this._stopped) return false;
      if (!this._dest) { this._early.sources.push(x); return true; } // connected when start() finishes
      if (!this._ctx) return false;
      const c = this._ctx;
      if (typeof AudioNode !== "undefined" && x instanceof AudioNode) {
        if (x.context === c) x.connect(this._dest);
        else {
          let bridge = this._bridges.get(x.context);
          if (!bridge) {
            bridge = x.context.createMediaStreamDestination();
            const src = c.createMediaStreamSource(bridge.stream);
            src.connect(this._dest);
            this._sources.push(src);
            this._bridges.set(x.context, bridge);
          }
          x.connect(bridge);
        }
      } else if (typeof MediaStream !== "undefined" && x instanceof MediaStream) {
        if (this._seen.has(x)) return true;
        if (!x.getAudioTracks().length) return false;
        const src = c.createMediaStreamSource(x);
        src.connect(this._dest);
        this._sources.push(src);
        this._seen.add(x);
      } else if (typeof HTMLMediaElement !== "undefined" && x instanceof HTMLMediaElement) {
        if (this._seen.has(x)) return true;
        const so = x.srcObject;
        if (typeof MediaStream !== "undefined" && so instanceof MediaStream && so.getAudioTracks().length) {
          this._seen.add(x);
          return this.addPartnerSource(so);
        }
        let stream = null;
        if (typeof x.captureStream === "function") { try { stream = x.captureStream(); } catch { stream = null; } }
        if (stream) {
          this._seen.add(x);
          const add = () => {
            if (!stream.getAudioTracks().length || this._stopped) return;
            const src = c.createMediaStreamSource(stream);
            src.connect(this._dest);
            this._sources.push(src);
          };
          if (stream.getAudioTracks().length) add();
          else stream.addEventListener?.("addtrack", add, { once: true });
        } else {
          const src = c.createMediaElementSource(x); // throws if the element was captured before
          src.connect(c.destination);                // keep it audible
          src.connect(this._dest);
          this._sources.push(src);
          this._seen.add(x);
        }
      } else return false;
      this._partner = "mixed";
      return true;
    } catch (e) {
      this._err(e);
      return false;
    }
  }

  _pump() {
    if (this._pumping) return this._pumping;
    this._pumping = (async () => {
      while (this._queue.length && !this._released) {
        const item = this._queue[0];
        if (!this._uploadOff && (await this._upload(item)) === "failed") {
          // Network trouble: keep the chunk (the first one holds the file header) and try again later.
          await this._waitOnline();
          continue;
        }
        this._queue.shift();
      }
    })().finally(() => { this._pumping = null; });
    return this._pumping;
  }

  async _upload({ seq, blob }) {
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await fetch(this._url("", `seq=${seq}`), {
          method: "POST", headers: { "content-type": this._mime.split(";")[0] || "audio/webm" }, body: blob,
        });
        if (res.ok) { this.uploaded++; return "ok"; }
        if ([400, 403, 404, 409, 413, 415].includes(res.status)) {
          // Permanent: the activity does not record, the session is gone or too old, or the recording is full
          // (a single oversized chunk is skipped; the others still upload).
          const d = await res.json().catch(() => ({}));
          if (res.status !== 413 || d.code === "recording_full") this._uploadOff = true;
          this._err(new Error(d.error || `Recording upload refused (${res.status}).`));
          return "refused";
        }
      } catch { /* network: retry */ }
      if (attempt < RETRIES) await sleep(BACKOFF_MS[attempt]);
    }
    this._err(new Error(`Recording chunk ${seq} could not be uploaded yet; will try again.`));
    return "failed";
  }

  _waitOnline() {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); try { removeEventListener("online", done); } catch { /* ignore */ } resolve(); };
      const t = setTimeout(done, OFFLINE_WAIT_MS);
      try { addEventListener("online", done); } catch { /* ignore */ }
    });
  }

  _sendKeepalive({ seq, blob }) {
    fetch(this._url("", `seq=${seq}`), {
      method: "POST", headers: { "content-type": this._mime.split(";")[0] || "audio/webm" }, body: blob, keepalive: true,
    }).catch(() => {});
  }

  _url(suffix = "", query = "") {
    const q = [query, this._run].filter(Boolean).join("&");
    return `${this.base}${suffix}${q ? `?${q}` : ""}`;
  }

  _meta(closed = false) {
    return JSON.stringify({ mime: this._mime, partnerAudio: this._partner, durationMs: this.elapsedMs(), closed });
  }

  /** Stops recording, waits for the last chunks to upload, then sends the metadata. Never rejects. */
  stop() {
    if (this._stopPromise) return this._stopPromise;
    this._stopPromise = (async () => {
      if (!this._rec) return;
      const durationMs = this.elapsedMs();
      this._stopped = true;
      try {
        if (this._rec.state !== "inactive") {
          await new Promise((resolve) => {
            this._rec.addEventListener("stop", resolve, { once: true });
            try { this._rec.stop(); } catch { resolve(); }
            setTimeout(resolve, 3000);
          });
        }
        await sleep(0); // let the last dataavailable queue its chunk
        await Promise.race([this._pump(), sleep(STOP_WAIT_MS)]);
        if (!this._uploadOff && this._seq > 0) {
          const body = JSON.stringify({ mime: this._mime, partnerAudio: this._partner, durationMs });
          for (let attempt = 0; attempt <= RETRIES; attempt++) {
            try {
              const res = await fetch(this._url("/meta"), { method: "POST", headers: { "content-type": "application/json" }, body });
              if (res.ok || (res.status >= 400 && res.status < 500)) break;
            } catch { /* retry */ }
            if (attempt < RETRIES) await sleep(BACKOFF_MS[attempt]);
          }
        }
      } catch (e) {
        this._err(e);
      } finally {
        this._release();
      }
    })();
    return this._stopPromise;
  }

  /** Best effort when the page is being closed: last small chunks with keepalive, and the metadata by beacon. */
  flushOnPageHide() {
    try {
      if (!this._rec || this._stopPromise || this._uploadOff) return;
      // The chunk requested here arrives asynchronously; ondataavailable sends it with keepalive.
      this._hiding = true;
      setTimeout(() => { this._hiding = false; }, 3000); // the page stayed (back/forward cache): back to normal
      try { if (this._rec.state === "recording") this._rec.requestData(); } catch { /* ignore */ }
      let budget = KEEPALIVE_MAX;
      for (const item of this._queue) {
        if (item.blob.size > budget) break;
        budget -= item.blob.size;
        this._sendKeepalive(item);
      }
      // closed: the server keeps the recording marked as possibly incomplete at the end.
      if (navigator.sendBeacon) navigator.sendBeacon(this._url("/meta"), new Blob([this._meta(true)], { type: "application/json" }));
    } catch { /* ignore */ }
  }

  _release() {
    this._released = true;
    for (const s of this._sources) { try { s.disconnect(); } catch { /* ignore */ } }
    this._sources = [];
    try { this._mic?.disconnect(); } catch { /* ignore */ }
    if (this._ownCtx) { try { this._ctx.close(); } catch { /* ignore */ } }
  }
}
