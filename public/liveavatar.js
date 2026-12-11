// Photoreal avatar in the browser: HeyGen LiveAvatar, FULL mode, used as a
// "talking head" only. Our app does speech recognition and Claude writes the
// replies; this module makes the avatar say our text verbatim.
//
// How it works (verified against docs.liveavatar.com and @heygen/liveavatar-web-sdk 0.0.21, 2026-12-10):
//   - The server (src/liveavatar.js) creates and starts the session and gives us
//     { livekit_url, livekit_client_token, session_id, session_token?, max_session_duration }.
//   - We join the LiveKit room with livekit-client (same library the official SDK
//     wraps; we use it directly so that the microphone is never captured or published).
//   - The avatar is the remote participant with identity "heygen"; LiveAvatar's
//     agent joins as "liveavatar-agent-<session_id>" and executes our commands.
//   - Commands: JSON on data topic "agent-control" (reliable), e.g.
//       { event_id, event_type: "avatar.speak_text", text }   { event_type: "avatar.interrupt" }
//   - Events: JSON on topic "agent-response": avatar.speak_started, avatar.speak_ended,
//     avatar.transcription, session.stopped { end_reason | stop_reason }.
//   - Keep-alive: POST https://api.liveavatar.com/v1/sessions/keep-alive with
//     Authorization: Bearer <session_token> (as the SDK does), so the session is not
//     ended for IDLE_TIMEOUT while the student is thinking or speaking.
//
// Usage:
//   button.onclick = async () => {
//     unlockLiveAvatarAudio();                        // synchronously, inside the click (iOS)
//     const info = await fetch(...).then(r => r.json()); // server: liveAvatarStart()
//     const live = await connectLiveAvatar(stage, info, { onState });
//     await live.speak("Bonjour ! Qu'est-ce que je vous sers ?");
//   };

const LIVEKIT_URL = "https://esm.sh/livekit-client@2.15.7"; // version the official SDK pins
const API = "https://api.liveavatar.com";
const AVATAR_IDENTITY = "heygen";
const AGENT_PREFIX = "liveavatar-agent-";
const TOPIC_CONTROL = "agent-control";
const TOPIC_RESPONSE = "agent-response";
const CONNECT_TIMEOUT_MS = 15_000;
const AGENT_WAIT_MS = 8_000;
const KEEP_ALIVE_MS = 60_000;

let livekitPromise = null;
/** Loads livekit-client from the CDN once (also usable to preload). */
export function loadLiveKit() {
  if (!livekitPromise) {
    livekitPromise = import(LIVEKIT_URL).catch((e) => {
      livekitPromise = null;
      throw new Error(`Could not load the video library (${e?.message || e}).`);
    });
  }
  return livekitPromise;
}

/** True if this browser can show a photoreal avatar (WebRTC available). */
export function isLiveAvatarSupported() {
  return typeof window !== "undefined" && typeof window.RTCPeerConnection === "function";
}

// ---------------------------------------------------------------- audio unlock

// Browsers (iOS Safari above all) only allow sound on a media element that was
// started during a user gesture. Connecting takes a few seconds, so the gesture
// has expired by then. Call unlockLiveAvatarAudio() synchronously inside the click
// handler: it creates and "plays" the <video> element that connectLiveAvatar() will use.
let primedVideo = null;
export function unlockLiveAvatarAudio() {
  if (typeof document === "undefined") return;
  if (!primedVideo) primedVideo = makeVideo();
  try {
    primedVideo.muted = false;
    const p = primedVideo.play();
    if (p && p.catch) p.catch(() => {});
  } catch { /* nothing to play yet: fine */ }
  loadLiveKit().catch(() => {}); // start downloading while the server works
}

function makeVideo() {
  const v = document.createElement("video");
  v.className = "la-video";
  v.autoplay = true;
  v.playsInline = true;
  v.setAttribute("playsinline", "");
  v.setAttribute("webkit-playsinline", "");
  v.disablePictureInPicture = true;
  v.setAttribute("aria-label", "Video of your conversation partner");
  return v;
}

// ---------------------------------------------------------------- styles

const STYLE_ID = "la-style";
function injectStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = `
.la-root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #0d0f14; border-radius: inherit; }
.la-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 50% 20%; background: transparent; }
.la-status { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: .6em;
  color: #fff; font: 500 .95rem/1.3 system-ui, sans-serif; text-shadow: 0 1px 2px rgba(0,0,0,.6); pointer-events: none; }
.la-status[hidden] { display: none; }
.la-spinner { width: 1.2em; height: 1.2em; border-radius: 50%; border: 2px solid rgba(255,255,255,.35); border-top-color: #fff;
  animation: la-spin 1s linear infinite; }
@keyframes la-spin { to { transform: rotate(360deg); } }
.la-unmute { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 2;
  padding: .55em 1em; border: 0; border-radius: 999px; background: var(--accent, #1f4fd1); color: var(--accent-ink, #fff);
  font: 600 .95rem system-ui, sans-serif; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.3); }
.la-unmute:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
.la-unmute[hidden] { display: none; }
@media (prefers-reduced-motion: reduce) { .la-spinner { animation: none; border-top-color: rgba(255,255,255,.35); } }
`;
  document.head.appendChild(s);
}

// ---------------------------------------------------------------- helpers

function uuid() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// Generous upper bound for how long the avatar takes to say `text` (French TTS
// is ~13-15 characters/second; slow speakers and network latency included).
export function expectedSpeechMs(text) {
  const chars = String(text || "").length;
  return Math.min(120_000, 4_000 + chars * 95);
}

function withTimeout(promise, ms, message) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(t));
}

// ---------------------------------------------------------------- main

/**
 * Joins the LiveAvatar room and shows the avatar's video inside `container`.
 * @param {HTMLElement} container  element to fill (its content is replaced while connected)
 * @param {{ livekit_url: string, livekit_client_token: string, session_id: string,
 *           session_token?: string, max_session_duration?: number }} startInfo  from liveAvatarStart()
 * @param {{ onState?: (s: "connecting"|"ready"|"speaking"|"idle"|"ended"|"error", detail?: any) => void,
 *           onEvent?: (event: object) => void, onAudioTrack?: (stream: MediaStream) => void,
 *           timeoutMs?: number, keepAlive?: boolean }} [options]
 *   onAudioTrack: called with the avatar's remote audio as a MediaStream when it arrives (whole-conversation recorder).
 * @returns {Promise<{ speak(text: string): Promise<void>, interrupt(): void, disconnect(): Promise<void>,
 *   readonly speaking: boolean, readonly ended: boolean, readonly sessionId: string, readonly video: HTMLVideoElement,
 *   readonly audioStream: MediaStream|null }>}
 * @throws Error if it cannot connect within ~15 s (the caller should then fall back to the illustrated avatar).
 */
export async function connectLiveAvatar(container, startInfo, { onState, onEvent, onAudioTrack, timeoutMs = CONNECT_TIMEOUT_MS, keepAlive = true } = {}) {
  if (!container) throw new Error("connectLiveAvatar: missing container.");
  if (!startInfo?.livekit_url || !startInfo?.livekit_client_token) {
    throw new Error("The photoreal avatar session is missing its connection details.");
  }
  if (!isLiveAvatarSupported()) throw new Error("This browser cannot show the photoreal avatar (no WebRTC).");

  const emit = (s, detail) => { try { onState?.(s, detail); } catch (e) { console.error(e); } };
  const sessionId = String(startInfo.session_id || "");
  let state = null; // set to "connecting" below
  let ended = false;
  let connectPhase = true; // true until connectLiveAvatar() has returned (or thrown)
  let room = null;
  let keepAliveTimer = null;
  // The partner's remote audio as a MediaStream (for the whole-conversation recorder); null until it arrives.
  let audioStream = null;
  const pending = []; // speak requests waiting for avatar.speak_ended: { id, resolve, reject, timer, text }
  const setState = (s, detail) => { if (state === s && s !== "error") return; state = s; emit(s, detail); };

  // --- DOM
  injectStyle();
  const root = document.createElement("div");
  root.className = "la-root";
  const video = primedVideo || makeVideo();
  primedVideo = null;
  const status = document.createElement("div");
  status.className = "la-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const spinner = document.createElement("span");
  spinner.className = "la-spinner";
  spinner.setAttribute("aria-hidden", "true");
  const statusText = document.createElement("span");
  statusText.textContent = "Connecting to your conversation partner…";
  status.append(spinner, statusText);
  const unmute = document.createElement("button");
  unmute.type = "button";
  unmute.className = "la-unmute";
  unmute.hidden = true;
  unmute.textContent = "Tap to turn on sound";
  unmute.setAttribute("aria-label", "Turn on the avatar's sound");
  root.append(video, status, unmute);
  const previous = Array.from(container.childNodes);
  container.replaceChildren(root);

  const showStatus = (text, spin = false) => {
    statusText.textContent = text;
    spinner.hidden = !spin;
    status.hidden = !text;
  };

  async function tryPlay() {
    try {
      video.muted = false;
      await video.play();
      unmute.hidden = true;
    } catch (e) {
      if (e?.name === "AbortError") return; // a newer play() call replaced this one
      // Autoplay with sound refused: play muted so the student sees the avatar, offer a button.
      video.muted = true;
      try { await video.play(); } catch { /* ignore */ }
      unmute.hidden = false;
    }
  }
  unmute.addEventListener("click", async () => {
    try { await room?.startAudio(); } catch { /* ignore */ }
    await tryPlay();
  });

  // --- speak bookkeeping
  function settle(entry, error) {
    const i = pending.indexOf(entry);
    if (i < 0) return; // already settled
    pending.splice(i, 1);
    clearTimeout(entry.timer);
    if (error) entry.reject(error); else entry.resolve();
    if (!pending.length && !ended) setState("idle");
  }
  function settleAll(error) { for (const e of pending.slice()) settle(e, error); }
  function armTimer(entry, ms) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => settle(entry), ms);
  }

  let abortConnect = () => {};
  const connectAborted = new Promise((_, reject) => { abortConnect = reject; });
  connectAborted.catch(() => {});

  function endSession(reason) {
    if (ended) return;
    if (connectPhase) { // still inside connectLiveAvatar(): make it throw instead
      abortConnect(new Error(`the session ended while connecting (${reason})`));
      return;
    }
    ended = true;
    clearInterval(keepAliveTimer);
    // Speech in progress was cut off: reject, so the caller can say the line another way.
    settleAll(new Error(`The photoreal avatar session ended (${reason}).`));
    showStatus(reason === "error" ? "The video connection was lost." : "The video session has ended.");
    setState("ended", reason);
  }

  function handleEvent(msg) {
    try { onEvent?.(msg); } catch (e) { console.error(e); }
    const type = msg?.event_type;
    if (type === "avatar.speak_started") {
      const entry = pending.find((p) => p.id === msg.source_event_id) || pending[0];
      if (entry) { entry.started = true; armTimer(entry, expectedSpeechMs(entry.text)); }
      setState("speaking");
    } else if (type === "avatar.speak_ended") {
      const entry = pending.find((p) => p.id === msg.source_event_id) || pending.find((p) => p.started) || pending[0];
      if (entry) settle(entry); else if (!ended) setState("idle");
    } else if (type === "session.stopped") {
      endSession(msg.end_reason || msg.stop_reason || "stopped");
      try { room?.disconnect(); } catch { /* ignore */ }
    }
  }

  function send(payload) {
    if (!room || ended || room.state !== "connected") throw new Error("The photoreal avatar is not connected.");
    const data = new TextEncoder().encode(JSON.stringify(payload));
    return room.localParticipant.publishData(data, { reliable: true, topic: TOPIC_CONTROL });
  }

  const agentIdentity = AGENT_PREFIX + sessionId;
  const hasAgent = () => !!room && Array.from(room.remoteParticipants.values()).some((p) => p.identity === agentIdentity);
  let agentWaiters = [];

  // --- connect
  setState("connecting");
  showStatus("Connecting to your conversation partner…", true);
  const deadline = Date.now() + timeoutMs; // one budget for loading the library + joining + first video frame
  const left = () => Math.max(1, deadline - Date.now());
  try {
    const LK = await withTimeout(Promise.race([connectAborted, loadLiveKit()]), left(), "loading the video library took too long");
    const { Room, RoomEvent, Track } = LK;
    room = new Room({ adaptiveStream: { pauseVideoInBackground: false }, dynacast: false });

    let haveVideo = false;
    let resolveVideo;
    const videoReady = new Promise((r) => { resolveVideo = r; });

    room.on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
      if (participant.identity !== AVATAR_IDENTITY) return;
      if (track.kind === Track.Kind.Video || track.kind === Track.Kind.Audio) {
        track.attach(video);
        if (track.kind === Track.Kind.Video) { haveVideo = true; resolveVideo(); }
        if (track.kind === Track.Kind.Audio && track.mediaStreamTrack && typeof MediaStream === "function") {
          try {
            audioStream = new MediaStream([track.mediaStreamTrack]);
            onAudioTrack?.(audioStream);
          } catch (e) { console.error(e); }
        }
      }
    });
    room.on(RoomEvent.TrackUnsubscribed, (track) => { try { track.detach(video); } catch { /* ignore */ } });
    room.on(RoomEvent.ParticipantConnected, (p) => {
      if (p.identity === agentIdentity) { agentWaiters.forEach((f) => f()); agentWaiters = []; }
    });
    room.on(RoomEvent.ParticipantDisconnected, (p) => {
      if (p.identity === AVATAR_IDENTITY && !ended) {
        endSession("avatar_left");
        try { room.disconnect(); } catch { /* ignore */ }
      }
    });
    room.on(RoomEvent.DataReceived, (payload, _participant, _kind, topic) => {
      if (topic !== TOPIC_RESPONSE) return;
      let msg = null;
      try { msg = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
      if (msg) handleEvent(msg);
    });
    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      if (!room.canPlaybackAudio) unmute.hidden = false;
    });
    room.on(RoomEvent.Reconnecting, () => { if (!ended && !connectPhase) { showStatus("Reconnecting…", true); setState("connecting"); } });
    room.on(RoomEvent.Reconnected, () => { if (!ended && !connectPhase) { showStatus(""); setState(pending.length ? "speaking" : "idle"); } });
    room.on(RoomEvent.Disconnected, () => endSession("disconnected"));

    await withTimeout(Promise.race([connectAborted, (async () => {
      // autoSubscribe is on by default; we never enable the microphone or camera.
      await room.connect(startInfo.livekit_url, startInfo.livekit_client_token);
      if (!haveVideo) await videoReady;
    })()]), left(), "the avatar did not appear in time");

    // play() can stay pending on some browsers; never let it block the connection.
    await Promise.race([connectAborted, tryPlay(), new Promise((r) => setTimeout(r, 3000))]);
    try { await Promise.race([room.startAudio(), new Promise((r) => setTimeout(r, 2000))]); } catch { /* needs a gesture: the unmute button handles it */ }
    connectPhase = false;
  } catch (e) {
    connectPhase = false;
    ended = true;
    try { await room?.disconnect(); } catch { /* ignore */ }
    try { video.pause(); video.srcObject = null; } catch { /* ignore */ }
    if (!primedVideo) primedVideo = video; // keep the gesture-unlocked element for a retry (iOS)
    container.replaceChildren(...previous);
    const err = new Error(`Could not connect to the photoreal avatar: ${e?.message || e}`);
    err.cause = e;
    setState("error", err);
    throw err;
  }

  // --- keep-alive (best effort)
  if (keepAlive && startInfo.session_token) {
    keepAliveTimer = setInterval(() => {
      if (ended) return clearInterval(keepAliveTimer);
      fetch(`${API}/v1/sessions/keep-alive`, {
        method: "POST",
        headers: { authorization: `Bearer ${startInfo.session_token}`, "content-type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
      }).catch(() => {});
    }, KEEP_ALIVE_MS);
  }

  showStatus("");
  setState("ready");
  setState("idle");

  function waitForAgent() {
    if (hasAgent()) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, AGENT_WAIT_MS); // try anyway after this
      agentWaiters.push(() => { clearTimeout(t); resolve(); });
    });
  }

  return {
    get sessionId() { return sessionId; },
    get speaking() { return pending.length > 0; },
    get ended() { return ended; },
    get video() { return video; },
    /** The avatar's remote audio (MediaStream), or null before it arrives. Also passed to options.onAudioTrack. */
    get audioStream() { return audioStream; },

    /** Makes the avatar say `text` verbatim. Resolves when it has finished (or after a timeout). */
    async speak(text) {
      const clean = String(text || "").replace(/\s+/g, " ").trim();
      if (!clean) return;
      if (ended) throw new Error("The photoreal avatar session has ended.");
      await waitForAgent();
      const id = uuid();
      if (ended) throw new Error("The photoreal avatar session has ended.");
      return new Promise((resolve, reject) => {
        const entry = { id, text: clean, resolve, reject, timer: null, started: false };
        pending.push(entry);
        // Until speak_started arrives, allow for start-up latency on top of the speech itself.
        armTimer(entry, expectedSpeechMs(clean) + 6_000);
        try {
          const p = send({ event_id: id, event_type: "avatar.speak_text", text: clean, session_id: sessionId });
          if (p && p.catch) p.catch((e) => settle(entry, e));
        } catch (e) {
          settle(entry, e);
        }
      });
    },

    /** Stops the current and queued speech at once. */
    interrupt() {
      if (ended) return;
      try { send({ event_id: uuid(), event_type: "avatar.interrupt", session_id: sessionId }); } catch { /* ignore */ }
      settleAll();
      setState("idle");
    },

    /** Leaves the room and restores the container. The caller also stops the session on the server. */
    async disconnect() {
      const wasEnded = ended;
      ended = true;
      clearInterval(keepAliveTimer);
      settleAll();
      try { await room?.disconnect(); } catch { /* ignore */ }
      try { video.pause(); video.srcObject = null; } catch { /* ignore */ }
      if (root.parentNode === container) container.replaceChildren(...previous);
      if (!wasEnded) { state = "ended"; emit("ended", "client"); }
    },
  };
}
