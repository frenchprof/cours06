// Photoreal avatar: HeyGen LiveAvatar (successor of HeyGen Interactive Avatar).
//
// Server-side helpers. Plain fetch, no Workers-only imports, so this module can
// also be imported in Node for tests.
//
// We use FULL mode, but only as a "talking head": our own app does speech
// recognition and Claude writes the replies; the avatar only speaks our text
// verbatim (event avatar.speak_text, sent by public/liveavatar.js). To make sure
// LiveAvatar's own STT/LLM never answers the student:
//   - no context_id is sent, so the avatar runs in "restricted mode" (it does not
//     respond to user input; docs/full-mode/configuration, "Context" warning);
//   - interactivity_type is PUSH_TO_TALK and we never send user.start_push_to_talk,
//     so VAD and ASR stay disabled (docs/full-mode/push-to-talk);
//   - the browser client never publishes the microphone to the room.
//
// API references verified on 2026-12-10 (https://docs.liveavatar.com/llms.txt):
//   POST /v1/sessions/token  (api-reference/full-mode/sessions/create-session-token)
//     header X-API-KEY; body { mode:"FULL", avatar_id (uuid), is_sandbox, video_settings:{quality, encoding},
//     max_session_duration (int seconds, <= tier limit), avatar_persona:{voice_id (uuid, optional), language},
//     interactivity_type: "CONVERSATIONAL"|"PUSH_TO_TALK" } -> { code, data:{ session_id, session_token }, message }
//   POST /v1/sessions/start  (api-reference/sessions/start-session)
//     header Authorization: Bearer <session_token>, no body -> 201 { data:{ session_id, livekit_url,
//     livekit_client_token, livekit_agent_token?, max_session_duration?, ws_url? } }
//   POST /v1/sessions/stop   (api-reference/sessions/stop-session)
//     header X-API-KEY (or Bearer); body { session_id, reason: "USER_CLOSED"|... }
//   GET  /v1/avatars/public?page&page_size<=100  (api-reference/avatar/list-public-avatars)
//   GET  /v1/avatars?page&page_size               (api-reference/avatar/list-user-avatars)
//     -> { data:{ count, next, results:[{ id, name, preview_url, status, is_expired, default_voice:{id,name} }] } }
//   GET  /v1/voices?page&page_size&voice_type=public|private  (api-reference/voices/list-voices)
//     -> { data:{ count, next, results:[{ id, name, description, language, gender, tags }] } }
//   GET  /v1/voices/{voice_id}/preview -> { data:{ audio_base64 } }  (api-reference/voices/get-voice-preview-by-id)
//   GET  /v1/languages -> French is { language:"French", code:"fr" }  (api-reference/languages/get-languages)
//   Sandbox: is_sandbox:true, only avatar dd73ea75-1218-4ef3-92ce-606d5f7fbc0a ("Wayne"), ~1 min sessions,
//     no credits used (docs/sandbox-mode).
//   Rate limits: 10 req/s per API key (token, lists), 5 req/s per session token (start/stop/keep-alive);
//     429 with Retry-After (seconds, <= 1) (docs/core-concepts/rate-limits).
//   Observed: successful envelopes carry code 1000; errors look like
//     { code: 4001, data: null, message: "Invalid API key" } with HTTP 401.

export const LIVEAVATAR_API = "https://api.liveavatar.com";
export const SANDBOX_AVATAR_ID = "dd73ea75-1218-4ef3-92ce-606d5f7fbc0a";
export const FRENCH = "fr"; // code from GET /v1/languages
const DEFAULT_MAX_SESSION_SEC = 3600; // our own cap (FULL mode costs 2 credits/min)
const MIN_SESSION_SEC = 120;
const REQUEST_TIMEOUT_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Error with an HTTP status, shaped like HttpError in src/worker.js
// ({ status, message, code }), so the router can turn it into a JSON error.
export class LiveAvatarError extends Error {
  constructor(status, message, code = "liveavatar_error", upstreamStatus = 0) {
    super(message);
    this.name = "LiveAvatarError";
    this.status = status;
    this.code = code;
    this.upstreamStatus = upstreamStatus; // HTTP status LiveAvatar answered with (0 = none)
  }
}

function requireKey(env) {
  const key = env && typeof env.LIVEAVATAR_API_KEY === "string" ? env.LIVEAVATAR_API_KEY.trim() : "";
  if (!key) {
    throw new LiveAvatarError(503,
      "Photoreal avatars are not configured on this server (LIVEAVATAR_API_KEY is missing).",
      "not_configured");
  }
  return key;
}

const isSandbox = (env) => String(env?.LIVEAVATAR_SANDBOX ?? "") === "1";
const isUuid = (v) => typeof v === "string" && UUID.test(v.trim());

function upstreamMessage(payload) {
  if (!payload || typeof payload !== "object") return "";
  if (typeof payload.message === "string" && payload.message) return payload.message;
  if (Array.isArray(payload.data) && payload.data[0]?.message) return String(payload.data[0].message);
  if (typeof payload.data?.message === "string") return payload.data.message;
  if (Array.isArray(payload.detail) && payload.detail[0]?.msg) {
    // FastAPI validation error: keep the field path, e.g. "body.avatar_persona.voice_id: Input should be a valid UUID".
    const d = payload.detail[0];
    const loc = Array.isArray(d.loc) ? d.loc.join(".") : "";
    return `${loc ? `${loc}: ` : ""}${d.msg}`;
  }
  if (typeof payload.detail === "string") return payload.detail;
  if (typeof payload.error === "string") return payload.error;
  return "";
}

// Turns a failed LiveAvatar response into a clear English LiveAvatarError.
export function mapApiError(httpStatus, payload, context = "") {
  const e = mapApiErrorInner(httpStatus, payload, context);
  e.upstreamStatus = httpStatus;
  return e;
}

function mapApiErrorInner(httpStatus, payload, context) {
  const msg = upstreamMessage(payload).slice(0, 300);
  const low = msg.toLowerCase();
  const where = context ? ` (${context})` : "";
  if (/duration/.test(low)) {
    return new LiveAvatarError(502,
      `LiveAvatar refused the session length${msg ? ` (${msg})` : ""}. Lower LIVEAVATAR_MAX_SESSION_SEC or the activity's time limit.`,
      "liveavatar_duration");
  }
  if (httpStatus === 402 || /credit|quota|balance|insufficient|payment/.test(low)) {
    return new LiveAvatarError(402,
      "The LiveAvatar account has run out of credits, so the photoreal avatar cannot start. Add credits on liveavatar.com, or use the illustrated avatar.",
      "liveavatar_no_credits");
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return new LiveAvatarError(502,
      `LiveAvatar rejected the server's credentials${where}. Check LIVEAVATAR_API_KEY.${msg ? ` (${msg})` : ""}`,
      "liveavatar_auth");
  }
  if (httpStatus === 429) {
    return new LiveAvatarError(503,
      "LiveAvatar is receiving too many requests right now. Please try again in a few seconds.",
      "liveavatar_rate_limited");
  }
  if (/voice/.test(low) && (httpStatus === 404 || httpStatus === 400 || httpStatus === 422)) {
    return new LiveAvatarError(502,
      `The chosen LiveAvatar voice is not available${msg ? ` (${msg})` : ""}. Pick another voice or leave it empty to use the avatar's own voice.`,
      "liveavatar_bad_voice");
  }
  if (/avatar/.test(low) && (httpStatus === 404 || httpStatus === 400 || httpStatus === 422 || /not found|invalid|expired|inactive|deleted/.test(low))) {
    return new LiveAvatarError(502,
      `The chosen photoreal avatar is not available on LiveAvatar${msg ? ` (${msg})` : ""}. Pick another avatar in the activity settings.`,
      "liveavatar_bad_avatar");
  }
  return new LiveAvatarError(502,
    `LiveAvatar request failed${where}: HTTP ${httpStatus}${msg ? `, ${msg}` : ""}.`,
    "liveavatar_upstream");
}

// One API call. Returns the envelope's `data`. Retries once on 429 (windows are 1 s).
async function call(path, { method = "GET", apiKey, bearer, body, context, fetchImpl = globalThis.fetch } = {}) {
  const headers = { accept: "application/json" };
  if (apiKey) headers["X-API-KEY"] = apiKey;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers["content-type"] = "application/json";

  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(LIVEAVATAR_API + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
      });
    } catch (e) {
      const timeout = e && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new LiveAvatarError(502,
        timeout ? `LiveAvatar did not answer in time${context ? ` (${context})` : ""}.`
                : `Could not reach LiveAvatar${context ? ` (${context})` : ""}: ${e?.message || e}`,
        "liveavatar_unreachable");
    }
    if (res.status === 429 && attempt === 0) {
      const wait = Math.min(2, Math.max(0.2, Number(res.headers?.get?.("retry-after")) || 1));
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    let payload = null;
    const text = await res.text().catch(() => "");
    try { payload = text ? JSON.parse(text) : null; } catch { payload = { message: text.slice(0, 200) }; }
    if (!res.ok) throw mapApiError(res.status, payload, context);
    return payload && typeof payload === "object" && "data" in payload ? payload.data : payload;
  }
}

// Seconds the LiveAvatar session may last: the activity's time limit + 3 minutes,
// at least 2 minutes, at most LIVEAVATAR_MAX_SESSION_SEC (default 3600).
export function sessionDuration(env, activity) {
  const cap = Math.max(MIN_SESSION_SEC, Number(env?.LIVEAVATAR_MAX_SESSION_SEC) || DEFAULT_MAX_SESSION_SEC);
  const min = Number(activity?.timeLimitMin);
  const wanted = (Number.isFinite(min) && min > 0 ? min : 10) * 60 + 180;
  return Math.round(Math.min(cap, Math.max(MIN_SESSION_SEC, wanted)));
}

// Builds the body of POST /v1/sessions/token. Exported for tests.
export function buildTokenRequest(env, activity) {
  const sandbox = isSandbox(env);
  const persona = activity?.persona || {};
  let avatarId = String(persona.liveAvatarId || env?.LIVEAVATAR_DEFAULT_AVATAR_ID || "").trim();
  if (sandbox) avatarId = SANDBOX_AVATAR_ID; // sandbox only offers this avatar
  if (!avatarId) {
    throw new LiveAvatarError(400,
      "No photoreal avatar is selected for this activity. Choose one in the activity settings.",
      "liveavatar_no_avatar");
  }
  if (!isUuid(avatarId)) {
    throw new LiveAvatarError(400, "The photoreal avatar id is not valid (it should be a UUID).", "liveavatar_bad_avatar");
  }
  const avatar_persona = { language: FRENCH };
  const voiceId = String(persona.liveAvatarVoiceId || "").trim();
  if (voiceId) {
    if (!isUuid(voiceId)) {
      throw new LiveAvatarError(400, "The LiveAvatar voice id is not valid (it should be a UUID).", "liveavatar_bad_voice");
    }
    avatar_persona.voice_id = voiceId;
  }
  const quality = ["very_high", "high", "medium", "low"].includes(env?.LIVEAVATAR_QUALITY) ? env.LIVEAVATAR_QUALITY : "high";
  return {
    mode: "FULL",
    avatar_id: avatarId,
    is_sandbox: sandbox,
    video_settings: { quality, encoding: "H264" },
    max_session_duration: sessionDuration(env, activity),
    avatar_persona, // no context_id on purpose: restricted mode, the avatar never answers by itself
    interactivity_type: "PUSH_TO_TALK", // VAD/ASR off until user.start_push_to_talk, which we never send
  };
}

/**
 * Creates and starts a LiveAvatar FULL-mode session for one conversation.
 * @param env Worker env (LIVEAVATAR_API_KEY, LIVEAVATAR_SANDBOX, optional LIVEAVATAR_DEFAULT_AVATAR_ID,
 *            LIVEAVATAR_MAX_SESSION_SEC, LIVEAVATAR_QUALITY)
 * @param {{ session?: object, activity: object }} args
 * @returns {Promise<{ session_id, livekit_url, livekit_client_token, max_session_duration, session_token, sandbox }>}
 *   session_token is the session-scoped JWT (not the API key); the browser uses it for keep-alive.
 */
export async function liveAvatarStart(env, { session, activity } = {}, { fetchImpl } = {}) {
  const apiKey = requireKey(env);
  const tokenBody = buildTokenRequest(env, activity);
  const tok = await call("/v1/sessions/token", {
    method: "POST", apiKey, body: tokenBody, context: "creating the session", fetchImpl,
  });
  if (!tok?.session_token || !tok?.session_id) {
    throw new LiveAvatarError(502, "LiveAvatar did not return a session token.", "liveavatar_upstream");
  }
  // Best effort, awaited (a Worker may cancel un-awaited requests once it has answered):
  // never leave a session running (and billing) that the browser will not join.
  const stopQuietly = () => liveAvatarStop(env, { liveSessionId: tok.session_id }, { fetchImpl }).catch(() => {});
  let started;
  try {
    started = await call("/v1/sessions/start", {
      method: "POST", bearer: tok.session_token, context: "starting the session", fetchImpl,
    });
  } catch (e) {
    // e.g. a timeout after LiveAvatar had in fact started the session.
    await stopQuietly();
    throw e;
  }
  if (!started?.livekit_url || !started?.livekit_client_token) {
    await stopQuietly();
    throw new LiveAvatarError(502, "LiveAvatar did not return the video room details.", "liveavatar_upstream");
  }
  void session; // part of the contract; not needed by the API
  return {
    session_id: started.session_id || tok.session_id,
    livekit_url: started.livekit_url,
    livekit_client_token: started.livekit_client_token,
    max_session_duration: started.max_session_duration || tokenBody.max_session_duration,
    session_token: tok.session_token,
    sandbox: tokenBody.is_sandbox,
  };
}

/**
 * Stops a LiveAvatar session (stops billing). A session that already ended is not an error.
 * @param {{ liveSessionId: string }} args
 */
export async function liveAvatarStop(env, { liveSessionId } = {}, { fetchImpl } = {}) {
  const apiKey = requireKey(env);
  if (!isUuid(liveSessionId)) {
    throw new LiveAvatarError(400, "Invalid LiveAvatar session id.", "liveavatar_bad_session");
  }
  try {
    await call("/v1/sessions/stop", {
      method: "POST", apiKey, body: { session_id: liveSessionId.trim(), reason: "USER_CLOSED" },
      context: "stopping the session", fetchImpl,
    });
  } catch (e) {
    // Already stopped / never started / unknown session: nothing left to stop.
    if (e instanceof LiveAvatarError && [400, 404, 409, 410, 422].includes(e.upstreamStatus)) return;
    throw e;
  }
}

async function listAll(path, apiKey, fetchImpl, maxPages, context) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const data = await call(`${path}${sep}page=${page}&page_size=100`, { apiKey, fetchImpl, context });
    const results = Array.isArray(data?.results) ? data.results : [];
    out.push(...results);
    if (!data?.next || results.length === 0) break;
  }
  return out;
}

const voiceRank = (v) => {
  const lang = `${v.language || ""}`.toLowerCase();
  if (/^fr\b|^fr[-_]|french|fran[cç]ais/.test(lang)) return 0;
  if (/multi/.test(lang)) return 1;
  return 2;
};

/**
 * Avatars and voices for the teacher's picker. French voices first, then multilingual ones.
 * @returns {Promise<{ avatars: Array<{id,name,preview_url,default_voice,is_custom,is_sandbox}>,
 *   voices: Array<{id,name,language,gender,description,tags,preview_url}>, sandbox: boolean, sandboxAvatarId: string }>}
 *   Voice previews are not URLs in this API: preview_url is null; use liveAvatarVoicePreview().
 */
export async function liveAvatarList(env, { fetchImpl } = {}) {
  const apiKey = requireKey(env);
  const sandbox = isSandbox(env);
  const [publicAvatars, userAvatars, publicVoices, privateVoices] = await Promise.all([
    listAll("/v1/avatars/public", apiKey, fetchImpl, 5, "listing avatars"),
    listAll("/v1/avatars", apiKey, fetchImpl, 3, "listing your avatars").catch(() => []),
    listAll("/v1/voices?voice_type=public", apiKey, fetchImpl, 5, "listing voices"),
    listAll("/v1/voices?voice_type=private", apiKey, fetchImpl, 2, "listing your voices").catch(() => []),
  ]);

  const seen = new Set();
  const avatars = [];
  for (const [list, custom] of [[userAvatars, true], [publicAvatars, false]]) {
    for (const a of list) {
      if (!a?.id || seen.has(a.id)) continue;
      if (a.is_expired || (a.status && a.status !== "ACTIVE")) continue;
      seen.add(a.id);
      avatars.push({
        id: a.id,
        name: String(a.name || "Avatar"),
        preview_url: a.preview_url || null,
        default_voice: a.default_voice ? { id: a.default_voice.id, name: a.default_voice.name } : null,
        is_custom: custom,
        is_sandbox: a.id === SANDBOX_AVATAR_ID,
      });
    }
  }
  if (sandbox && !seen.has(SANDBOX_AVATAR_ID)) {
    avatars.unshift({ id: SANDBOX_AVATAR_ID, name: "Wayne (sandbox)", preview_url: null, default_voice: null, is_custom: false, is_sandbox: true });
  }
  if (sandbox) avatars.sort((a, b) => Number(b.is_sandbox) - Number(a.is_sandbox));

  const vseen = new Set();
  const voices = [];
  for (const v of [...privateVoices, ...publicVoices]) {
    if (!v?.id || vseen.has(v.id)) continue;
    vseen.add(v.id);
    voices.push({
      id: v.id,
      name: String(v.name || "Voice"),
      language: v.language || "",
      gender: v.gender || "",
      description: v.description || "",
      tags: Array.isArray(v.tags) ? v.tags : [],
      preview_url: null,
    });
  }
  voices.sort((a, b) => voiceRank(a) - voiceRank(b) || a.name.localeCompare(b.name));

  return { avatars, voices, sandbox, sandboxAvatarId: SANDBOX_AVATAR_ID };
}

/**
 * Audio preview of a voice (base64-encoded audio, as LiveAvatar returns it).
 * Optional extra for the teacher's picker: GET /v1/voices/{id}/preview.
 * @returns {Promise<{ audio_base64: string }>}
 */
export async function liveAvatarVoicePreview(env, voiceId, { fetchImpl } = {}) {
  const apiKey = requireKey(env);
  if (!isUuid(voiceId)) throw new LiveAvatarError(400, "Invalid voice id.", "liveavatar_bad_voice");
  const data = await call(`/v1/voices/${encodeURIComponent(voiceId.trim())}/preview`, {
    apiKey, fetchImpl, context: "voice preview",
  });
  return { audio_base64: String(data?.audio_base64 || "") };
}
