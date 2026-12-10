// Realistic voices through ElevenLabs text-to-speech.
// Docs checked Dec 2026 (elevenlabs.io/docs/api-reference/text-to-speech/convert, /docs/models, /v2/voices):
//   POST /v1/text-to-speech/{voice_id}?output_format=mp3_44100_64
//     body { text, model_id, language_code?, apply_text_normalization?, voice_settings { stability, similarity_boost, style, use_speaker_boost, speed } }
//     voice_settings.speed: 0.7 .. 1.2 (default 1). Not used by the eleven_v3 family.
//     eleven_v3 stability only accepts 0, 0.5 or 1 ("creative", "natural", "robust").
//     language_code: ISO 639-1; "not supported for multilingual_v2 models" (rejected), honoured by flash v2.5 / v3 / v4.
//     Flash v2.5 has text normalisation OFF by default (numbers, prices, dates may be misread): we ask for "on".
//     A 401 whose detail.status is "quota_exceeded" means the credits are used up, not a bad key.
//   GET /v2/voices?page_size=..&next_page_token=..  → { voices: [{ voice_id, name, category, labels, preview_url, verified_languages }], has_more, next_page_token }
// The key never leaves the server: the browser calls our /api/sessions/{id}/tts route, which calls synthesize().

const API = "https://api.elevenlabs.io";
export const MAX_TTS_CHARS = 1200; // matches the longest line the router accepts (str(b.text, 1200))
export const DEFAULT_MODEL = "eleven_flash_v2_5"; // ~100 ms latency, French, honours language_code
const SPEED_MIN = 0.7, SPEED_MAX = 1.2;
const UPSTREAM_TIMEOUT_MS = 15000;

// Models that reject language_code (older / multilingual v1-v2 / English-only models). Every newer model accepts it.
const noLanguageCode = (m) => /^eleven_(multilingual_v[12]|monolingual|english|turbo_v2$|flash_v2$)/.test(m);
const isV3 = (m) => /^eleven_v3/.test(m);
const wantsNormalization = (m) => /^eleven_(flash|turbo)_v2_5/.test(m);
// Remembered per isolate: if the account refuses apply_text_normalization, stop sending it.
let normalizationRefused = false;

function httpError(status, message, code = "tts_error") {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

function requireKey(env) {
  const key = env && typeof env.ELEVENLABS_API_KEY === "string" ? env.ELEVENLABS_API_KEY.trim() : "";
  if (!key) throw httpError(503, "Realistic voices are not configured on the server (ELEVENLABS_API_KEY is missing).", "not_configured");
  return key;
}

// ---------------------------------------------------------------- defaults

// Premade ElevenLabs voices: available to every account, and they speak French with the
// multilingual / flash v2.5 models. Ids verified against the ElevenLabs voice library.
export const PREMADE_VOICES = {
  female_young: "EXAVITQu4vr4xnSDxMaL",  // Sarah: young, warm, reassuring
  female_young2: "cgSgspJ2msm6clMCkdW9", // Jessica: young, bright, playful
  female_middle: "XrExE9yKIg1WjnnlVkGX", // Matilda: middle-aged, professional alto
  female_older: "pFZP5JQG7iQjIQuC4Bku",  // Lily: mature, velvety (no older female premade exists)
  male_young: "TX3LPaxmHKxFdv7VOQHJ",    // Liam: young, energetic
  male_middle: "JBFqnCBsd6RMkjVDRZzb",   // George: middle-aged, warm
  male_middle2: "onwK4e9ZLuTAKqWW03F9",  // Daniel: middle-aged, steady, formal
  male_older: "pqHfZKP75CvOlQylNhV4",    // Bill: old, wise, mature
};

function ageBand(persona) {
  const age = Number(persona?.age);
  if (Number.isFinite(age) && age > 0) return age < 33 ? "young" : age < 58 ? "middle" : "older";
  const s = persona?.seniority;
  if (s === "student" || s === "junior") return "young";
  if (s === "retired") return "older";
  return "middle";
}

// Sensible default voice for a persona. Optional env overrides (e.g. a native French voice
// added to the account): ELEVENLABS_VOICE_FEMALE, ELEVENLABS_VOICE_MALE.
export function defaultVoiceFor(persona, env) {
  const male = persona?.gender === "male";
  const override = env && (male ? env.ELEVENLABS_VOICE_MALE : env.ELEVENLABS_VOICE_FEMALE);
  if (typeof override === "string" && /^[A-Za-z0-9]{10,40}$/.test(override.trim())) return override.trim();
  const band = ageBand(persona);
  const traits = Array.isArray(persona?.traits) ? persona.traits : [];
  const formal = traits.includes("formal") || traits.includes("demanding") || persona?.relationship === "official" || persona?.relationship === "examiner";
  if (male) {
    if (band === "young") return PREMADE_VOICES.male_young;
    if (band === "older") return PREMADE_VOICES.male_older;
    return formal ? PREMADE_VOICES.male_middle2 : PREMADE_VOICES.male_middle;
  }
  if (band === "young") return traits.includes("humorous") || traits.includes("chatty") ? PREMADE_VOICES.female_young2 : PREMADE_VOICES.female_young;
  if (band === "older") return PREMADE_VOICES.female_older;
  return PREMADE_VOICES.female_middle;
}

// Voice settings shaped by the persona's personality.
export function voiceSettingsFor(persona) {
  const t = new Set(Array.isArray(persona?.traits) ? persona.traits : []);
  let stability = 0.5, style = 0.15;
  if (t.has("chatty") || t.has("humorous") || t.has("warm")) { stability -= 0.08; style += 0.1; }
  if (t.has("nervous")) { stability -= 0.12; style += 0.1; }
  if (t.has("grumpy") || t.has("sceptical")) { style += 0.1; }
  if (t.has("formal") || t.has("reserved") || t.has("patient")) { stability += 0.12; style -= 0.08; }
  const clamp = (v) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
  return { stability: clamp(stability), similarity_boost: 0.75, style: clamp(style), use_speaker_boost: true };
}

// Personality nudges the speaking speed a little (busy people talk faster, patient ones slower).
function traitSpeedFactor(persona) {
  const t = new Set(Array.isArray(persona?.traits) ? persona.traits : []);
  let f = 1;
  if (t.has("busy") || t.has("nervous")) f += 0.05;
  if (t.has("patient")) f -= 0.04;
  return f;
}

// Maps the app's speech rate (0.5 .. 1.5, 1 = normal) to ElevenLabs speed (0.7 .. 1.2).
export function mapRate(rate) {
  const r = Number(rate);
  if (!Number.isFinite(r)) return 1;
  const v = r <= 1 ? 1 - (1 - Math.max(0.5, r)) * ((1 - SPEED_MIN) / 0.5) : 1 + (Math.min(1.5, r) - 1) * ((SPEED_MAX - 1) / 0.5);
  return Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, v)) * 100) / 100;
}

function cleanText(text) {
  let t = typeof text === "string" ? text : "";
  t = t.replace(/\[[A-Z]+\]/g, " ")             // control marks like [FIN]
    .replace(/[*_#`~]+/g, "")                   // markdown
    .replace(/\s+/g, " ").trim();
  if (t.length > MAX_TTS_CHARS) {
    const cut = t.slice(0, MAX_TTS_CHARS);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf("… "));
    t = end > MAX_TTS_CHARS * 0.5 ? cut.slice(0, end + 1) : cut;
  }
  return t;
}

// The timeout covers the wait for the response headers only, so a long audio stream is never cut.
async function upstreamFetch(url, init) {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS) : 0;
  try {
    return await fetch(url, ctrl ? { ...init, signal: ctrl.signal } : init);
  } catch {
    throw httpError(502, "Could not reach the voice service.", "tts_network");
  } finally {
    clearTimeout(timer);
  }
}

const discard = (res) => { try { res.body?.cancel?.(); } catch { /* ignore */ } };

async function upstreamError(res) {
  let detail = "", kind = "";
  try {
    const data = await res.json();
    const d = data?.detail;
    detail = typeof d === "string" ? d : (d?.message || (Array.isArray(d) ? d[0]?.msg : "") || "");
    kind = typeof d?.status === "string" ? d.status : (typeof d?.code === "string" ? d.code : "");
  } catch { /* not JSON */ }
  const s = res.status;
  if (s === 402 || /quota|credit|payment/i.test(kind)) {
    return httpError(429, "The ElevenLabs credits are used up for now. The browser voice is used instead.", "tts_quota");
  }
  if (s === 401 || s === 403) return httpError(502, "The ElevenLabs API key was refused. Check ELEVENLABS_API_KEY.", "tts_auth");
  if (s === 404) return httpError(400, "This ElevenLabs voice was not found. Choose another voice.", "voice_not_found");
  if (s === 429) return httpError(429, "The voice service is busy or the quota is used up. Try again shortly.", "tts_rate_limited");
  if (s === 400 || s === 422) return httpError(400, `The voice service rejected the request${detail ? `: ${String(detail).slice(0, 200)}` : "."}`, "tts_rejected");
  return httpError(502, "The voice service is unavailable right now.", "tts_upstream");
}

// ---------------------------------------------------------------- synthesis

export async function synthesize(env, { text, persona, rate } = {}) {
  const key = requireKey(env);
  const clean = cleanText(text);
  if (!clean) throw httpError(400, "There is no text to speak.", "empty_text");
  const requested = typeof persona?.voice?.elevenVoiceId === "string" ? persona.voice.elevenVoiceId.trim() : "";
  const voiceId = /^[A-Za-z0-9]{10,40}$/.test(requested) ? requested : defaultVoiceFor(persona, env);
  const model = (typeof env.ELEVENLABS_MODEL === "string" && env.ELEVENLABS_MODEL.trim()) || DEFAULT_MODEL;

  const voice_settings = voiceSettingsFor(persona);
  if (isV3(model)) {
    // v3 only accepts three stability presets; it has no speed setting.
    voice_settings.stability = voice_settings.stability < 0.4 ? 0 : voice_settings.stability > 0.6 ? 1 : 0.5;
  } else {
    const r = Number(rate);
    voice_settings.speed = mapRate((Number.isFinite(r) ? r : 1) * traitSpeedFactor(persona));
  }
  const payload = { text: clean, model_id: model, voice_settings };
  if (!noLanguageCode(model)) payload.language_code = "fr";
  if (wantsNormalization(model) && !normalizationRefused) payload.apply_text_normalization = "on";

  const url = `${API}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`;
  const call = () => upstreamFetch(url, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify(payload),
  });
  let res = await call();
  if ((res.status === 400 || res.status === 422) && payload.apply_text_normalization) {
    // Some plans refuse normalisation on Flash: retry once without it and remember.
    const detail = await res.clone().text().catch(() => "");
    if (/normali[sz]/i.test(detail)) {
      normalizationRefused = true;
      discard(res);
      delete payload.apply_text_normalization;
      res = await call();
    }
  }
  if (res.status >= 500) {
    // One quick retry for a transient upstream failure.
    discard(res);
    await new Promise((r) => setTimeout(r, 250));
    res = await call();
  }
  if (!res.ok) throw await upstreamError(res);
  return new Response(res.body, {
    status: 200,
    headers: {
      "content-type": "audio/mpeg",
      "cache-control": "no-store",
      "x-voice-id": voiceId,
    },
  });
}

// ---------------------------------------------------------------- voice list

const AGE_MAP = { young: "young", middle_aged: "middle_aged", "middle-aged": "middle_aged", middle: "middle_aged", old: "old", senior: "old", elderly: "old" };

function simplify(v) {
  const labels = v.labels && typeof v.labels === "object" ? v.labels : {};
  const langs = Array.isArray(v.verified_languages) ? v.verified_languages : [];
  const fr = langs.find((l) => (l?.language || "").toLowerCase().startsWith("fr"));
  const language = (labels.language || (fr ? "fr" : "")).toLowerCase();
  const gender = (labels.gender || "").toLowerCase();
  return {
    voice_id: String(v.voice_id || ""),
    name: String(v.name || "").slice(0, 120),
    gender: gender === "male" || gender === "female" ? gender : (gender || ""),
    age: AGE_MAP[(labels.age || "").toLowerCase()] || (labels.age || ""),
    accent: String((fr && fr.accent) || labels.accent || ""),
    language,
    french: language === "fr" || !!fr,
    category: String(v.category || ""),
    preview_url: String((fr && fr.preview_url) || v.preview_url || ""),
    labels,
  };
}

function rank(v) {
  // Native French voices first, then premade (multilingual, available everywhere), then the rest.
  return (v.french ? 0 : 10) + (v.category === "premade" ? 0 : 1);
}

export async function listVoices(env) {
  const key = requireKey(env);
  const out = [];
  let token = "";
  for (let page = 0; page < 5; page++) {
    const q = new URLSearchParams({ page_size: "100", include_total_count: "false" });
    if (token) q.set("next_page_token", token);
    const res = await upstreamFetch(`${API}/v2/voices?${q}`, { headers: { "xi-api-key": key, accept: "application/json" } });
    if (!res.ok) throw await upstreamError(res);
    const data = await res.json().catch(() => null);
    for (const v of Array.isArray(data?.voices) ? data.voices : []) if (v?.voice_id) out.push(simplify(v));
    if (!data?.has_more || !data?.next_page_token) break;
    token = data.next_page_token;
  }
  const seen = new Set();
  const voices = out.filter((v) => (seen.has(v.voice_id) ? false : seen.add(v.voice_id)))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return { voices };
}
