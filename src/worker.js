import Anthropic from "@anthropic-ai/sdk";
import {
  PRESETS, LEVELS, FORMATS, TRAITS, VARIETIES, GRAMMAR, FUNCTIONS, RELATIONSHIPS, SENIORITY, SCENE_IDS, APPEARANCE,
} from "./presets.js";
import {
  conversationSystemPrompt, WRAP_UP_NOTE, FINAL_NOTE, CONTINUE_NOTE, pacingNote, helpPrompt,
  evaluationPrompt, evaluationSchema, EXPRESSIONS,
} from "./prompts.js";
import { mockReply, mockEvaluation, mockHelp } from "./mock.js";
import { liveAvatarStart, liveAvatarStop, liveAvatarList, liveAvatarVoicePreview } from "./liveavatar.js";
import { synthesize, listVoices } from "./tts.js";

const HARD_MAX_TURNS = 40;          // student turns per session, whatever the activity says
const MAX_TURN_CHARS = 800;         // one student utterance
const MAX_AUDIO_BYTES = 700_000;    // one recorded utterance (~2.5 min of 32 kbit/s opus)
// Whole-conversation recording (see public/recorder.js): timeslice chunks of one MediaRecorder run.
const REC_MAX_CHUNK_R2 = 1_500_000; // one chunk when stored in R2
const REC_MAX_CHUNK_D1 = 900_000;   // one chunk when stored in D1 (row size limit is 2 MB)
const REC_MAX_TOTAL = 40_000_000;   // whole recording of one session
const REC_MAX_SEQ = 9999;
const REC_MAX_MS = 4 * 3600_000;    // positions in the recording (recAt, marks) must be within 4 h
const REC_GRACE_MIN = 15;           // uploads accepted until time limit + this, counted from the session start
const MAX_HELP_PER_SESSION = 30;
const MAX_TRIES_PER_TURN = 3;       // AI attempts for the same student turn (retries after errors)
const MAX_AVATAR_STARTS = 3;        // photoreal avatar (re)connections per session
const LOCK_MS = 90_000;             // a turn in progress blocks other turns for at most this long
const END_MARK = /\s*\[FIN\]\s*/gi;
const EXPR_TAG = /^\s*\[(neutral|smile|surprised|skeptical|sceptical|concerned)\]\s*/i;
const ANY_TAG = /\[(neutral|smile|surprised|skeptical|sceptical|concerned)\]\s*/gi;
// Fixed lines the student page may play to test the sound before the conversation starts.
const SOUND_CHECK_LINES = ["Bonjour ! Voici ma voix.", "Bonjour ! Si vous m'entendez bien, tout fonctionne."];
const FALLBACK_LINE = "Pardon, vous pouvez m'en dire un peu plus ?";

// ---------------------------------------------------------------- helpers

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
const err = (status, message, code = "error", extra = {}) => json({ error: message, code, ...extra }, status);
const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);

export class HttpError extends Error {
  constructor(status, message, code = "error", extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

async function body(req, limit = 200_000) {
  const text = await req.text();
  if (text.length > limit) throw new HttpError(413, "Request too large.");
  try { return text ? JSON.parse(text) : {}; } catch { throw new HttpError(400, "Invalid JSON."); }
}

function str(v, max = 2000) { return typeof v === "string" ? v.slice(0, max).trim() : ""; }
function num(v, lo, hi, dflt) {
  if (v === null || v === undefined || v === "") return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}
function oneOf(v, list, dflt) { return list.includes(v) ? v : dflt; }
function ids(v, allowed, max = 12) {
  return [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === "string" && allowed.includes(x)))].slice(0, max);
}

function newCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function timingSafeEqual(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

const clientIp = (req) => req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

// Fixed-window counter in D1. Returns the new count, or null if the limit was already reached.
async function hit(env, key, limit, windowSec) {
  const win = Math.floor(Date.now() / 1000 / windowSec);
  const k = `${key}:${win}`;
  await env.DB.prepare("INSERT OR IGNORE INTO counters (key, n, expires) VALUES (?, 0, ?)")
    .bind(k, (win + 1) * windowSec).run();
  const r = await env.DB.prepare("UPDATE counters SET n = n + 1 WHERE key = ? AND n < ? RETURNING n").bind(k, limit).first();
  return r ? r.n : null;
}
async function peek(env, key, windowSec) {
  const win = Math.floor(Date.now() / 1000 / windowSec);
  const r = await env.DB.prepare("SELECT n FROM counters WHERE key = ?").bind(`${key}:${win}`).first();
  return r ? r.n : 0;
}

async function requireTeacher(req, env) {
  if (!env.TEACHER_PASSWORD) throw new HttpError(503, "TEACHER_PASSWORD is not configured on the server.", "not_configured");
  const ipKey = "login:" + (await sha256(clientIp(req))).slice(0, 16);
  if ((await peek(env, ipKey, 900)) >= 20) {
    throw new HttpError(429, "Too many wrong passwords. Wait 15 minutes and try again.", "locked");
  }
  const h = req.headers.get("authorization") || "";
  const given = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!given || !(await timingSafeEqual(given, env.TEACHER_PASSWORD))) {
    await hit(env, ipKey, 1000, 900);
    throw new HttpError(401, "Wrong teacher password.", "unauthorized");
  }
}

// ---------------------------------------------------------------- activities

function sanitizePersona(p) {
  p = p && typeof p === "object" ? p : {};
  const ap = p.appearance && typeof p.appearance === "object" ? p.appearance : {};
  return {
    name: str(p.name, 60),
    gender: oneOf(p.gender, ["female", "male"], "female"),
    age: Math.round(num(p.age, 6, 99, 35)),
    role: str(p.role, 120),
    relationship: oneOf(p.relationship, Object.keys(RELATIONSHIPS), "stranger"),
    seniority: oneOf(p.seniority, Object.keys(SENIORITY), "experienced"),
    traits: ids(p.traits, Object.keys(TRAITS), 4),
    register: oneOf(p.register, ["tu", "vous", "auto"], "auto"),
    variety: oneOf(p.variety, Object.keys(VARIETIES), "france"),
    appearance: {
      skin: Math.round(num(ap.skin, 1, 6, 3)),
      hair: oneOf(ap.hair, APPEARANCE.hair, "short"),
      hairColor: oneOf(ap.hairColor, APPEARANCE.hairColor, "brown"),
      facialHair: oneOf(ap.facialHair, APPEARANCE.facialHair, "none"),
      glasses: !!ap.glasses,
      outfit: oneOf(ap.outfit, APPEARANCE.outfit, "auto"),
    },
    voice: { elevenVoiceId: str(p.voice?.elevenVoiceId, 64).replace(/[^A-Za-z0-9_-]/g, "") },
    liveAvatarId: str(p.liveAvatarId, 64).replace(/[^A-Za-z0-9-]/g, ""),
    liveAvatarVoiceId: str(p.liveAvatarVoiceId, 64).replace(/[^A-Za-z0-9-]/g, ""),
  };
}

function sanitizeProps(p) {
  if (!p || typeof p !== "object") return null;
  const items = (Array.isArray(p.items) ? p.items : []).slice(0, 12)
    .map((i) => ({ label: str(i?.label, 60), value: str(i?.value, 60) })).filter((i) => i.label);
  if (!items.length) return null;
  return { title: str(p.title, 60), items };
}

// Hands-free turn-taking: how long a silence ends the student's turn (beginners need longer).
const PAUSE_BY_LEVEL = { A1: 2.5, A2: 2.2, B1: 1.8, B2: 1.5, C1: 1.3 };
function pauseSecFor(a) {
  const def = PAUSE_BY_LEVEL[a?.level] || 1.8;
  if (a?.pauseSec === undefined || a?.pauseSec === null || a?.pauseSec === "") return def;
  return Math.round(num(a.pauseSec, 0.8, 6, def) * 10) / 10;
}

// Normalises an activity coming from the teacher editor. Unknown fields are dropped.
export function sanitizeActivity(input) {
  const a = input || {};
  const rubric = (Array.isArray(a.rubric) ? a.rubric : [])
    .slice(0, 12)
    .map((c, i) => ({
      id: (str(c.id || c.name, 40).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || `c${i + 1}`),
      name: str(c.name, 120) || `Criterion ${i + 1}`,
      description: str(c.description, 1200),
      max: num(c.max, 0.5, 100, 5),
    }));
  // ids must be unique for the JSON schema
  const seen = new Set();
  for (const c of rubric) { while (seen.has(c.id)) c.id += "_"; seen.add(c.id); }
  const f = a.focus && typeof a.focus === "object" ? a.focus : {};
  const maxTurns = Math.round(num(a.maxTurns, 2, HARD_MAX_TURNS, 20));
  return {
    title: str(a.title, 160) || "Speaking activity",
    level: oneOf(a.level, LEVELS, "B1"),
    format: oneOf(a.format, Object.keys(FORMATS), "free"),
    scene: oneOf(a.scene, SCENE_IDS, "salon"),
    props: sanitizeProps(a.props),
    persona: sanitizePersona(a.persona),
    focus: {
      grammar: ids(f.grammar, Object.keys(GRAMMAR), 6),
      functions: ids(f.functions, Object.keys(FUNCTIONS), 6),
      vocabulary: str(f.vocabulary, 300),
      intensity: oneOf(f.intensity, ["light", "strong"], "light"),
    },
    avatarMode: oneOf(a.avatarMode, ["illustrated", "photoreal", "none"], "illustrated"),
    voiceEngine: oneOf(a.voiceEngine, ["browser", "elevenlabs"], "browser"),
    feedbackLanguage: oneOf(a.feedbackLanguage, ["en", "fr"], "en"),
    aiRole: str(a.aiRole, 1500),
    studentRole: str(a.studentRole, 800),
    scenario: str(a.scenario, 4000),
    studentInstructions: str(a.studentInstructions, 2000),
    studentInstructionsEn: str(a.studentInstructionsEn, 2000),
    goals: (Array.isArray(a.goals) ? a.goals : String(a.goals || "").split("\n"))
      .map((g) => str(g, 300)).filter(Boolean).slice(0, 15),
    openingLine: str(a.openingLine, 600),
    aiBehavior: str(a.aiBehavior, 3000),
    correction: oneOf(a.correction, ["none", "recast", "explicit"], "recast"),
    speechRate: num(a.speechRate, 0.5, 1.5, 0.9),
    minTurns: Math.min(maxTurns, Math.round(num(a.minTurns, 0, HARD_MAX_TURNS, 6))),
    maxTurns,
    timeLimitMin: num(a.timeLimitMin, 1, 60, 10),
    showAiText: oneOf(a.showAiText, ["always", "on_request", "never"], "on_request"),
    allowTyping: !!a.allowTyping,
    allowEnglishHelp: !!a.allowEnglishHelp,
    recordAudio: !!a.recordAudio,
    recordConversation: !!a.recordConversation,
    turnTaking: oneOf(a.turnTaking, ["auto", "tap"], "auto"),
    pauseSec: pauseSecFor(a),
    oneAttempt: !!a.oneAttempt,
    feedbackToStudent: oneOf(a.feedbackToStudent, ["none", "comments", "full"], "comments"),
    pronunciation: a.pronunciation !== false,
    rubric: rubric.length ? rubric : [{ id: "global", name: "Overall performance", description: "", max: 20 }],
  };
}

// What a student may see about an activity (no hidden scenario or teacher instructions).
function publicActivity(code, a, env) {
  const p = a.persona;
  return {
    code,
    title: a.title, level: a.level, format: a.format, formatLabel: FORMATS[a.format],
    scene: a.scene, props: a.props,
    persona: {
      name: p.name, gender: p.gender, age: p.age, role: p.role, relationship: p.relationship,
      relationshipLabel: RELATIONSHIPS[p.relationship], variety: p.variety, appearance: p.appearance,
    },
    focus: {
      grammar: a.focus.grammar.map((id) => ({ id, label: GRAMMAR[id][0], fr: GRAMMAR[id][1] })),
      functions: a.focus.functions.map((id) => ({ id, label: FUNCTIONS[id][0], fr: FUNCTIONS[id][1] })),
    },
    avatarMode: a.avatarMode === "photoreal" && !env?.LIVEAVATAR_API_KEY ? "illustrated" : a.avatarMode,
    voiceEngine: a.voiceEngine === "elevenlabs" && !env?.ELEVENLABS_API_KEY ? "browser" : a.voiceEngine,
    feedbackLanguage: a.feedbackLanguage,
    aiRole: a.aiRole, studentRole: a.studentRole,
    studentInstructions: a.studentInstructions, studentInstructionsEn: a.studentInstructionsEn,
    goals: a.goals,
    speechRate: a.speechRate, minTurns: a.minTurns, maxTurns: a.maxTurns, timeLimitMin: a.timeLimitMin,
    showAiText: a.showAiText, allowTyping: a.allowTyping, allowEnglishHelp: a.allowEnglishHelp,
    recordAudio: a.recordAudio, recordConversation: a.recordConversation, feedbackToStudent: a.feedbackToStudent,
    turnTaking: a.turnTaking === "tap" ? "tap" : "auto", pauseSec: pauseSecFor(a),
    rehearsal: isMock(env || {}),
    rubric: a.rubric.map(({ name, max, description }) => ({ name, max, description })),
  };
}

async function getActivity(env, code) {
  const row = await env.DB.prepare("SELECT code, data, active, opening_cache FROM activities WHERE code = ?")
    .bind(String(code || "").toUpperCase()).first();
  if (!row) return null;
  return { code: row.code, active: !!row.active, openingCache: row.opening_cache, data: sanitizeActivity(JSON.parse(row.data)) };
}

async function getSession(env, id) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const s = await env.DB.prepare("SELECT * FROM sessions WHERE id = ?").bind(id).first();
  if (!s) return null;
  s.transcript = JSON.parse(s.transcript || "[]");
  s.ai_evaluation = s.ai_evaluation ? JSON.parse(s.ai_evaluation) : null;
  s.teacher_scores = s.teacher_scores ? JSON.parse(s.teacher_scores) : null;
  return s;
}

async function bumpUsage(env, field, by = 1) {
  await env.DB.prepare(
    `INSERT INTO usage_daily (day, ${field}) VALUES (?, ?)
     ON CONFLICT(day) DO UPDATE SET ${field} = ${field} + ?`,
  ).bind(today(), by, by).run();
}

// Atomically adds `by` to today's counter unless it would pass `cap`. Returns false when capped.
async function claimUsage(env, field, cap, by = 1) {
  await env.DB.prepare("INSERT OR IGNORE INTO usage_daily (day) VALUES (?)").bind(today()).run();
  const r = await env.DB.prepare(`UPDATE usage_daily SET ${field} = ${field} + ? WHERE day = ? AND ${field} + ? <= ? RETURNING ${field}`)
    .bind(by, today(), by, cap).first();
  return !!r;
}

// Each session may call the AI a bounded number of times, whatever the client does.
async function claimSessionCall(env, s, act) {
  const cap = Math.min(HARD_MAX_TURNS, act.maxTurns) * 2 + MAX_HELP_PER_SESSION + 10;
  const r = await env.DB.prepare("UPDATE sessions SET ai_calls = ai_calls + 1 WHERE id = ? AND ai_calls < ? RETURNING ai_calls")
    .bind(s.id, cap).first();
  if (!r) throw new HttpError(429, "This conversation has used all its AI requests.", "session_cap");
}

// ---------------------------------------------------------------- Claude

const isMock = (env) => env.MOCK_AI === "1" || env.MOCK_AI === 1 || env.MOCK_AI === true;

async function callClaude(env, { system, messages, maxTokens, effort, schema, model, cache = false, timeout = 45_000, maxRetries = 1 }) {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, "ANTHROPIC_API_KEY is not configured on the server.", "not_configured");
  if (!(await claimUsage(env, "ai_calls", Number(env.MAX_AI_CALLS_PER_DAY || 6000)))) {
    throw new HttpError(429, "Today's usage limit has been reached. Please try again tomorrow or tell your teacher.", "daily_cap");
  }

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries, timeout });
  const params = {
    model: model || env.CHAT_MODEL || "claude-opus-5-5",
    max_tokens: maxTokens,
    ...(cache ? { cache_control: { type: "ephemeral" } } : {}),
    system: cache ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] : system,
    messages,
    output_config: { effort, ...(schema ? { format: { type: "json_schema", schema } } : {}) },
  };

  let res;
  try {
    // Server-side fallback: if a safety classifier declines, the API retries on another model.
    res = await client.beta.messages.create({
      ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
    });
  } catch (e) {
    if (e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message || "")) {
      // The chosen model does not accept server-side fallbacks: run it without them.
      res = await client.messages.create(params);
    } else {
      if (e instanceof Anthropic.BadRequestError) console.error("Claude 400:", e.message);
      throw e;
    }
  }
  if (res.stop_reason === "refusal") throw new HttpError(422, "The AI declined to answer that.", "refusal");
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  if (!text) throw new HttpError(502, "The AI returned an empty answer.", "empty");
  return text;
}

// Splits a raw partner line into { text, expression, ended }.
export function parseReply(raw) {
  let expression = "neutral";
  const m = raw.match(EXPR_TAG);
  if (m) expression = m[1].toLowerCase() === "sceptical" ? "skeptical" : m[1].toLowerCase();
  const ended = /\[FIN\]/i.test(raw);
  const text = raw
    .replace(EXPR_TAG, "")
    .replace(ANY_TAG, "")
    .replace(END_MARK, " ")
    .replace(/\*\*?|__|#+\s|`/g, "")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/^"+|"+$/g, "")
    .trim();
  return { text, expression: EXPRESSIONS.includes(expression) ? expression : "neutral", ended };
}

function toMessages(transcript) {
  // Claude needs the first message to be from the user; the opening line is an assistant turn.
  const msgs = [{ role: "user", content: "[La conversation commence. Parle en premier, en restant dans ton rôle.]" }];
  for (const m of transcript) {
    if (m.role === "ai" && m.text) msgs.push({ role: "assistant", content: `[${m.expression || "neutral"}] ${m.text}` });
    else if (m.role === "student" && !m.refused) {
      const t = m.text.trim() || "[silence — rien n'a été entendu]";
      msgs.push({ role: "user", content: t });
    }
  }
  // Merge consecutive same-role messages (e.g. two student turns after an API failure)
  const merged = [];
  for (const m of msgs) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += "\n" + m.content;
    else merged.push({ ...m });
  }
  return merged;
}

async function aiTurn(env, activity, transcript, note) {
  if (isMock(env)) return mockReply(activity, transcript, note);
  const messages = toMessages(transcript);
  if (note) messages.push({ role: "system", content: note });
  return callClaude(env, {
    system: conversationSystemPrompt(activity),
    messages,
    maxTokens: 4000,
    effort: env.CHAT_EFFORT || "low",
    cache: true,
    timeout: 45_000,
    maxRetries: 1,
  });
}

async function evaluate(env, activity, session) {
  if (!session.transcript.some((m) => m.role === "student" && m.text.trim())) {
    throw new HttpError(400, "The student did not say anything, so there is nothing to assess.", "no_answers");
  }
  const helpCount = session.transcript.filter((m) => m.role === "help").length;
  const { results: clips } = await env.DB.prepare("SELECT turn FROM audio_clips WHERE session_id = ?").bind(session.id).all();
  const clipTurns = new Set(clips.map((c) => c.turn));
  let k = 0;
  const transcript = session.transcript.map((m) => (m.role === "student" ? { ...m, audio: clipTurns.has(++k) } : m));
  let result;
  if (isMock(env)) {
    result = mockEvaluation(activity, transcript);
  } else {
    const text = await callClaude(env, {
      system: "You assess oral French performances for a university teacher. Reply only with the requested JSON.",
      messages: [{ role: "user", content: evaluationPrompt(activity, session, transcript, helpCount) }],
      maxTokens: 16000,
      effort: env.EVAL_EFFORT || "medium",
      schema: evaluationSchema(activity.rubric, activity.focus),
      model: env.EVAL_MODEL || env.CHAT_MODEL || "claude-opus-5-5",
      timeout: 300_000,
      maxRetries: 0, // a long generation must not be killed and billed again
    });
    try { result = JSON.parse(text); } catch { throw new HttpError(502, "The evaluation could not be read.", "bad_eval"); }
  }
  // Clamp scores and compute the total on the server: the model never decides arithmetic.
  let total = 0, max = 0;
  const criteria = activity.rubric.map((c) => {
    const r = (result.criteria || {})[c.id] || {};
    const score = Math.round(num(r.score, 0, c.max, 0) * 2) / 2;
    total += score; max += c.max;
    return {
      id: c.id, name: c.name, max: c.max, score,
      justification: str(r.justification, 2000),
      evidence: (Array.isArray(r.evidence) ? r.evidence : []).map((e) => str(e, 400)).slice(0, 6),
    };
  });
  const focusGrammar = activity.focus.grammar.map((id) => {
    const r = (result.focus_grammar || {})[id] || {};
    const attempts = Math.round(num(r.attempts, 0, 200, 0));
    return {
      id, label: GRAMMAR[id][0], fr: GRAMMAR[id][1],
      attempts, correct: Math.min(attempts, Math.round(num(r.correct, 0, 200, 0))),
      examples: (Array.isArray(r.examples) ? r.examples : []).slice(0, 4).map((x) => ({
        quote: str(x?.quote, 300), ok: !!x?.ok, correction: str(x?.correction, 300),
      })),
      comment: str(r.comment, 600),
    };
  });
  const focusFunctions = activity.focus.functions.map((id) => {
    const r = (result.focus_functions || {})[id] || {};
    return { id, label: FUNCTIONS[id][0], achieved: oneOf(r.achieved, ["yes", "partly", "no"], "no"), evidence: str(r.evidence, 500) };
  });
  return {
    criteria, total, max,
    focus_grammar: focusGrammar,
    focus_functions: focusFunctions,
    strengths: (result.strengths || []).map((s) => str(s, 500)).slice(0, 6),
    improvements: (result.improvements || []).map((s) => str(s, 500)).slice(0, 6),
    errors: (result.errors || []).slice(0, 10).map((e) => ({
      quote: str(e.quote, 300), correction: str(e.correction, 300),
      explanation: str(e.explanation, 500), category: str(e.category, 30),
    })),
    pronunciation_notes: activity.pronunciation ? str(result.pronunciation_notes, 2000) : "",
    intercultural_notes: str(result.intercultural_notes, 1500),
    comment_student: str(result.comment_student, 3000),
    comment_teacher: str(result.comment_teacher, 3000),
    reliability: oneOf(result.reliability, ["high", "medium", "low"], "medium"),
    reliability_reason: str(result.reliability_reason, 1000),
    generated_at: now(),
    model: isMock(env) ? "mock" : (env.EVAL_MODEL || env.CHAT_MODEL || "claude-opus-5-5"),
  };
}

function studentFeedback(activity, ev) {
  if (!ev || activity.feedbackToStudent === "none") return null;
  const fb = {
    comment: ev.comment_student,
    strengths: ev.strengths,
    improvements: ev.improvements,
    errors: ev.errors,
    focusGrammar: (ev.focus_grammar || []).map(({ label, fr, attempts, correct, examples, comment }) => ({ label, fr, attempts, correct, examples, comment })),
    focusFunctions: (ev.focus_functions || []).map(({ label, achieved, evidence }) => ({ label, achieved, evidence })),
    intercultural: ev.intercultural_notes || "",
  };
  if (activity.feedbackToStudent === "full") {
    fb.criteria = ev.criteria.map(({ name, max, score, justification }) => ({ name, max, score, justification }));
    fb.total = ev.total; fb.max = ev.max;
  }
  return fb;
}

// Claims the evaluation so concurrent /finish calls do not each pay for one.
async function runEvaluation(env, a, s, { force = false } = {}) {
  const claim = await env.DB.prepare(
    `UPDATE sessions SET status = 'evaluating', eval_attempts = eval_attempts + 1,
       finished_at = COALESCE(finished_at, ?)
     WHERE id = ? AND status IN ('active','finished','evaluated','evaluating') AND (? OR (status IN ('active','finished') AND eval_attempts < 3))
     RETURNING id`,
  ).bind(now(), s.id, force ? 1 : 0).first();
  if (!claim) return null;
  try {
    s.finished_at = s.finished_at || now();
    const ev = await evaluate(env, a.data, s);
    await env.DB.prepare("UPDATE sessions SET ai_evaluation = ?, status = 'evaluated' WHERE id = ?")
      .bind(JSON.stringify(ev), s.id).run();
    return ev;
  } catch (e) {
    await env.DB.prepare("UPDATE sessions SET status = ? WHERE id = ?").bind(s.ai_evaluation ? "evaluated" : "finished", s.id).run();
    throw e;
  }
}

async function stopLive(env, s) {
  if (!s.live_id || !env.LIVEAVATAR_API_KEY) return;
  try { await liveAvatarStop(env, { liveSessionId: s.live_id }); } catch (e) { console.warn("liveavatar stop", e.message); }
  await env.DB.prepare("UPDATE sessions SET live_id = NULL WHERE id = ?").bind(s.id).run();
}

async function openingFor(env, a) {
  if (a.data.openingLine) {
    const p = parseReply(a.data.openingLine);
    return { text: p.text, expression: EXPR_TAG.test(a.data.openingLine) ? p.expression : "smile" };
  }
  if (a.openingCache) return JSON.parse(a.openingCache);
  const p = parseReply(await aiTurn(env, a.data, [], null));
  const o = { text: p.text || "Bonjour !", expression: p.expression };
  // Cache it so starting a session never needs an AI call again for this activity.
  await env.DB.prepare("UPDATE activities SET opening_cache = ? WHERE code = ?").bind(JSON.stringify(o), a.code).run();
  return o;
}

// ---------------------------------------------------------------- routes

async function route(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, "");
  const m = req.method;
  let r;

  if (p === "/api/health") {
    return json({
      ok: true,
      mock: isMock(env),
      anthropicKey: !!env.ANTHROPIC_API_KEY,
      teacherPassword: !!env.TEACHER_PASSWORD,
      db: !!env.DB,
      features: { elevenlabs: !!env.ELEVENLABS_API_KEY, liveavatar: !!env.LIVEAVATAR_API_KEY },
    });
  }

  // ---------- student ----------
  if ((r = p.match(/^\/api\/activity\/([A-Za-z0-9]{4,12})$/)) && m === "GET") {
    const a = await getActivity(env, r[1]);
    if (!a || !a.active) return err(404, "Activity code not found, or the activity is closed.", "not_found");
    return json(publicActivity(a.code, a.data, env));
  }

  if (p === "/api/sessions" && m === "POST") {
    const b = await body(req, 5000);
    const a = await getActivity(env, b.code);
    if (!a || !a.active) return err(404, "Activity code not found, or the activity is closed.", "not_found");
    const name = str(b.name, 100);
    if (!name) return err(400, "Please enter your name.");
    const studentId = str(b.studentId, 60);
    if (a.data.oneAttempt) {
      if (!studentId) return err(400, "Please enter your student number: this activity allows one attempt per student.");
      const prev = await env.DB.prepare("SELECT 1 FROM sessions WHERE activity_code = ? AND lower(replace(student_id, ' ', '')) = ? AND turns > 0")
        .bind(a.code, studentId.toLowerCase().replace(/\s/g, "")).first();
      if (prev) return err(409, "You have already done this activity. Only one attempt is allowed.", "one_attempt");
    }
    const ipHash = (await sha256(clientIp(req))).slice(0, 16);
    if ((await hit(env, `ip:${ipHash}`, Number(env.MAX_SESSIONS_PER_IP_PER_HOUR || 60), 3600)) === null) {
      return err(429, "Too many conversations started from this network. Please wait a little and try again.", "ip_cap");
    }
    if ((await hit(env, `act:${a.code}`, Number(env.MAX_SESSIONS_PER_ACTIVITY_PER_DAY || 300), 86400)) === null) {
      return err(429, "This activity has reached its limit for today. Please tell your teacher.", "activity_cap");
    }
    if (!(await claimUsage(env, "sessions", Number(env.MAX_SESSIONS_PER_DAY || 400)))) {
      return err(429, "Too many conversations today. Please try again tomorrow.", "daily_cap");
    }
    const id = crypto.randomUUID();
    const opening = await openingFor(env, a);
    const transcript = [{ role: "ai", text: opening.text, expression: opening.expression, t: now() }];
    await env.DB.prepare(
      `INSERT INTO sessions (id, activity_code, student_name, student_id, status, transcript, turns, started_at, client_info)
       VALUES (?, ?, ?, ?, 'active', ?, 0, ?, ?)`,
    ).bind(id, a.code, name, studentId, JSON.stringify(transcript), now(), str(b.clientInfo, 300)).run();
    return json({ sessionId: id, activity: publicActivity(a.code, a.data, env), opening: opening.text, expression: opening.expression });
  }

  // Lets a student resume after a page reload (the session id acts as the key).
  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})$/)) && m === "GET") {
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Conversation not found.");
    const a = await getActivity(env, s.activity_code);
    if (!a) return err(404, "This activity was deleted.");
    const elapsedMin = (Date.now() - new Date(s.started_at).getTime()) / 60000;
    const last = [...s.transcript].reverse().find((x) => x.role === "ai");
    return json({
      sessionId: s.id, status: s.status, turns: s.turns, studentName: s.student_name,
      elapsedMin: Math.round(elapsedMin * 10) / 10,
      expression: last?.expression || "neutral",
      activity: publicActivity(a.code, a.data, env),
      transcript: s.transcript.filter((x) => x.role === "ai" || (x.role === "student" && !x.refused)).map(({ role, text }) => ({ role, text })),
      feedback: s.status === "evaluated" ? studentFeedback(a.data, s.ai_evaluation) : null,
    });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/turn$/)) && m === "POST") {
    const b = await body(req, 10_000);
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Conversation not found.");
    if (s.status !== "active") return err(409, "This conversation has ended.", "ended");
    const a = await getActivity(env, s.activity_code);
    if (!a) return err(404, "This activity was deleted.");
    const act = a.data;
    const text = str(b.text, MAX_TURN_CHARS);
    const turnId = str(b.turnId, 40) || crypto.randomUUID();
    const typed = !!b.typed && act.allowTyping;
    const elapsedMin = (Date.now() - new Date(s.started_at).getTime()) / 60000;
    const maxTurns = Math.min(act.maxTurns, HARD_MAX_TURNS);
    if (elapsedMin > act.timeLimitMin + 5) return err(409, "Time is up.", "time_up");

    // Same turn sent again (lost response or retry after an error)?
    const idx = s.transcript.findIndex((x) => x.role === "student" && x.turnId === turnId);
    if (idx >= 0) {
      const after = s.transcript[idx + 1];
      if (after && after.role === "ai") {
        return json({ reply: after.text, expression: after.expression || "neutral", ended: s.status !== "active", turn: s.turns, maxTurns, elapsedMin: Math.round(elapsedMin * 10) / 10 });
      }
      if (idx !== s.transcript.length - 1) return err(409, "This answer is out of date.", "stale");
    }
    const isRetry = idx >= 0;
    const turns = isRetry ? s.turns : s.turns + 1;
    if (!isRetry && turns > maxTurns) return err(409, "This conversation has ended.", "ended");

    // Claim the turn: only one request per session may be talking to the AI at a time.
    const lockUntil = Date.now() + LOCK_MS;
    const claimed = await env.DB.prepare(
      "UPDATE sessions SET busy_until = ? WHERE id = ? AND status = 'active' AND turns = ? AND (busy_until IS NULL OR busy_until < ?) RETURNING id",
    ).bind(lockUntil, s.id, s.turns, Date.now()).first();
    if (!claimed) return err(409, "Your previous answer is still being processed. Please wait a moment.", "busy");

    const release = (transcript, nTurns, extra = "") => env.DB.prepare(
      `UPDATE sessions SET transcript = ?, turns = ?, busy_until = NULL${extra} WHERE id = ?`,
    ).bind(JSON.stringify(transcript), nTurns, s.id);

    let entry;
    if (isRetry) {
      entry = s.transcript[idx];
      entry.tries = (entry.tries || 1) + 1;
      if (entry.tries > MAX_TRIES_PER_TURN) {
        await release(s.transcript, s.turns).run();
        return err(429, "The AI could not answer this several times. Please say something different.", "too_many_tries");
      }
    } else {
      // Repeat/slower requests since the last turn, recorded for the teacher and the evaluator.
      const events = (Array.isArray(b.events) ? b.events : []).filter((e) => ["repeat", "slower", "show_text"].includes(e)).slice(0, 10);
      for (const e of events) s.transcript.push({ role: "event", text: `student pressed "${e === "show_text" ? "show text" : e}"`, t: now() });
      const conf = typeof b.confidence === "number" && Number.isFinite(b.confidence) ? Math.round(Math.min(1, Math.max(0, b.confidence)) * 100) / 100 : undefined;
      entry = {
        role: "student", text, t: now(), typed, turnId, tries: 1,
        confidence: conf,
        alternatives: Array.isArray(b.alternatives) ? b.alternatives.slice(0, 3).map((x) => str(x, 300)).filter(Boolean) : undefined,
      };
      s.transcript.push(entry);
    }
    // Positions in the whole-conversation recording (ms since it started), if the client records.
    if (act.recordConversation) applyRecAt(s.transcript, entry, b.recAt);

    const notes = [pacingNote(act, turns, elapsedMin)];
    let final = false;
    if (turns >= maxTurns || elapsedMin >= act.timeLimitMin) { notes.push(FINAL_NOTE); final = true; }
    else if (turns >= Math.max(act.minTurns - 1, maxTurns - 2) || (elapsedMin >= act.timeLimitMin - 1.5 && turns >= act.minTurns - 1)) notes.push(WRAP_UP_NOTE);

    let parsed;
    try {
      await claimSessionCall(env, s, act);
      parsed = parseReply(await aiTurn(env, act, s.transcript, notes.join("\n")));
      // The AI said goodbye too early: ask once for a continuation instead.
      if (parsed.ended && !final && turns < act.minTurns) {
        await claimSessionCall(env, s, act);
        const again = parseReply(await aiTurn(env, act, s.transcript, notes.concat(CONTINUE_NOTE).join("\n")));
        if (again.text) parsed = { ...again, ended: false };
        else parsed.ended = false;
      }
    } catch (e) {
      if (e instanceof HttpError && e.code === "refusal") {
        // Do not keep text the AI refused: it would be resent on every later turn.
        if (isRetry) entry.refused = true; else s.transcript.splice(s.transcript.indexOf(entry), 1);
        await release(s.transcript, isRetry ? s.turns : s.turns).run();
        throw new HttpError(422, "The conversation partner could not answer that. Please say it differently.", "refusal", { turn: s.turns });
      }
      // Keep the student's words even if the AI failed; the client can retry with the same turnId.
      await release(s.transcript, turns).run();
      if (e instanceof HttpError) { e.extra = { ...e.extra, turn: turns, retryable: true }; throw e; }
      throw Object.assign(e, { turn: turns });
    }
    if (!parsed.text) parsed = { text: FALLBACK_LINE, expression: "neutral", ended: false };
    const ended = final || (parsed.ended && turns >= act.minTurns);
    s.transcript.push({ role: "ai", text: parsed.text, expression: parsed.expression, t: now() });
    if (ended) {
      await release(s.transcript, turns, ", status = 'finished', finished_at = '" + now() + "'").run();
    } else {
      await release(s.transcript, turns).run();
    }
    return json({ reply: parsed.text, expression: parsed.expression, ended, turn: turns, maxTurns, elapsedMin: Math.round(elapsedMin * 10) / 10 });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/help$/)) && m === "POST") {
    const b = await body(req, 2000);
    const s = await getSession(env, r[1]);
    if (!s || s.status !== "active") return err(404, "Conversation not found or finished.");
    const a = await getActivity(env, s.activity_code);
    if (!a || !a.data.allowEnglishHelp) return err(403, "Help is not enabled for this activity.");
    const kind = b.kind === "hint" ? "hint" : "translate";
    const helps = s.transcript.filter((x) => x.role === "help").length;
    if (helps >= MAX_HELP_PER_SESSION) return err(429, "You have used all the help for this conversation.");
    const lastAi = [...s.transcript].reverse().find((x) => x.role === "ai");
    if (!lastAi) return err(400, "Nothing to translate yet.");
    await claimSessionCall(env, s, a.data);
    const text = isMock(env)
      ? mockHelp(kind, lastAi.text)
      : await callClaude(env, {
        system: "You help a learner of French during a spoken practice activity. Be brief.",
        messages: [{ role: "user", content: helpPrompt(a.data, lastAi.text, kind) }],
        maxTokens: 2000, effort: "low", timeout: 30_000, maxRetries: 1,
      });
    // Append without overwriting a turn saved meanwhile.
    for (let i = 0; i < 3; i++) {
      const cur = await getSession(env, s.id);
      cur.transcript.push({ role: "help", kind, text, t: now() });
      const ok = await env.DB.prepare("UPDATE sessions SET transcript = ? WHERE id = ? AND turns = ? AND (busy_until IS NULL OR busy_until < ?) RETURNING id")
        .bind(JSON.stringify(cur.transcript), s.id, cur.turns, Date.now()).first();
      if (ok) break;
      await new Promise((res) => setTimeout(res, 1500));
    }
    return json({ text });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/tts$/)) && m === "POST") {
    const b = await body(req, 4000);
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Conversation not found.");
    if (!env.ELEVENLABS_API_KEY) return err(503, "Realistic voices are not configured.", "not_configured");
    const a = await getActivity(env, s.activity_code);
    if (!a || a.data.voiceEngine !== "elevenlabs") return err(403, "Realistic voices are not enabled for this activity.");
    const text = str(b.text, 1200);
    // Only the partner's own lines can be spoken, so this is not a free text-to-speech service.
    if (!SOUND_CHECK_LINES.includes(text) && !s.transcript.some((x) => x.role === "ai" && x.text === text)) return err(400, "Unknown line.");
    if ((await hit(env, `tts:${s.id}`, (Math.min(a.data.maxTurns, HARD_MAX_TURNS) + 2) * 4, 86400)) === null) {
      return err(429, "Voice limit reached for this conversation.", "tts_cap");
    }
    if (!(await claimUsage(env, "tts_chars", Number(env.MAX_TTS_CHARS_PER_DAY || 200_000), text.length))) {
      return err(429, "Today's voice limit has been reached.", "daily_cap");
    }
    const rate = num(b.rate, 0.5, 1.5, a.data.speechRate);
    return synthesize(env, { text, persona: a.data.persona, rate });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/liveavatar\/(start|stop)$/)) && m === "POST") {
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Conversation not found.");
    if (r[2] === "stop") { await stopLive(env, s); return json({ ok: true }); }
    if (s.status !== "active") return err(409, "This conversation has ended.", "ended");
    const a = await getActivity(env, s.activity_code);
    if (!a || a.data.avatarMode !== "photoreal") return err(403, "The photoreal avatar is not enabled for this activity.");
    const n = await env.DB.prepare("UPDATE sessions SET avatar_starts = avatar_starts + 1 WHERE id = ? AND avatar_starts < ? RETURNING avatar_starts")
      .bind(s.id, MAX_AVATAR_STARTS).first();
    if (!n) return err(429, "The photoreal avatar could not be started again for this conversation.", "avatar_cap");
    if (!(await claimUsage(env, "avatar_sessions", Number(env.MAX_AVATAR_SESSIONS_PER_DAY || 100)))) {
      return err(429, "Today's photoreal avatar limit has been reached.", "daily_cap");
    }
    await stopLive(env, s);
    const info = await liveAvatarStart(env, { session: s, activity: a.data });
    await env.DB.prepare("UPDATE sessions SET live_id = ? WHERE id = ?").bind(info.session_id, s.id).run();
    return json(info);
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/audio$/)) && m === "POST") {
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Conversation not found.");
    // The last clip may arrive just after the conversation ended.
    const lateMs = s.finished_at ? Date.now() - new Date(s.finished_at).getTime() : 0;
    if (s.status !== "active" && lateMs > 10 * 60 * 1000) return err(409, "This conversation has ended.", "ended");
    const a = await getActivity(env, s.activity_code);
    if (!a || !a.data.recordAudio) return err(403, "Recording is not enabled.");
    const turn = Math.round(num(url.searchParams.get("turn"), 1, HARD_MAX_TURNS, 0));
    if (turn < 1 || turn > s.turns) return err(400, "Invalid turn number.");
    if (await env.DB.prepare("SELECT 1 FROM audio_clips WHERE session_id = ? AND turn = ?").bind(s.id, turn).first()) {
      return err(409, "Already recorded.");
    }
    const mime = (req.headers.get("content-type") || "audio/webm").split(";")[0].slice(0, 40);
    if (!/^audio\/[a-z0-9.+-]+$/.test(mime)) return err(400, "Invalid audio type.");
    const buf = await req.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_AUDIO_BYTES) return err(413, "Recording too long.");
    await env.DB.prepare("INSERT OR IGNORE INTO audio_clips (session_id, turn, mime, data, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(s.id, turn, mime, buf, now()).run();
    return json({ ok: true });
  }

  // Whole-conversation recording: chunk upload, final metadata, and AI line start marks (contract in public/recorder.js).
  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/recording(?:\/(meta|mark|resumed))?$/)) && m === "POST") {
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Conversation not found.");
    const a = await getActivity(env, s.activity_code);
    if (!a || !a.data.recordConversation) return err(403, "Conversation recording is not enabled for this activity.", "not_enabled");
    const elapsedMin = (Date.now() - new Date(s.started_at).getTime()) / 60000;
    if (elapsedMin > a.data.timeLimitMin + REC_GRACE_MIN) return err(409, "This conversation is too old to add to its recording.", "too_late");
    if (r[2] === "resumed") {
      // The student reloaded the page and resumed: the rest of the conversation is not recorded (one run per session).
      await env.DB.prepare("UPDATE recording_meta SET resumed = 1 WHERE session_id = ?").bind(s.id).run();
      return json({ ok: true });
    }
    // One MediaRecorder run per session: the first run id wins; another run (e.g. after a reload) is refused,
    // because its chunks would overwrite or could not be joined to the first run's.
    const run = url.searchParams.get("run");
    if (run !== null) {
      if (!/^[A-Za-z0-9-]{1,40}$/.test(run)) return err(400, "Invalid recording run.");
      await env.DB.prepare(
        `INSERT INTO recording_meta (session_id, started_at, run_id) VALUES (?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET run_id = CASE WHEN run_id = '' THEN excluded.run_id ELSE run_id END`,
      ).bind(s.id, Date.now(), run).run();
      const cur = await env.DB.prepare("SELECT run_id FROM recording_meta WHERE session_id = ?").bind(s.id).first();
      if (cur && cur.run_id !== run) return err(409, "This conversation already has a recording.", "other_run");
    }
    if (r[2] === "meta") {
      const b = await body(req, 2000);
      const mime = recMime(b.mime);
      const partner = b.partnerAudio === "mixed" ? "mixed" : "mic-only";
      const dur = recMs(b.durationMs);
      // closed: sent by a beacon as the page closes; the last seconds may be missing, so not finalized.
      const fin = b.closed ? 0 : 1;
      await env.DB.prepare(
        `INSERT INTO recording_meta (session_id, mime, partner_audio, started_at, duration_ms, finalized) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET mime = CASE WHEN excluded.mime != '' THEN excluded.mime ELSE mime END,
           partner_audio = excluded.partner_audio, duration_ms = COALESCE(excluded.duration_ms, duration_ms),
           finalized = MAX(finalized, excluded.finalized)`,
      ).bind(s.id, mime || "", partner, Date.now(), dur ?? null, fin).run();
      return json({ ok: true });
    }
    if (r[2] === "mark") {
      const b = await body(req, 1000);
      const ai = Number(b.ai);
      const at = recMs(b.recStartMs);
      if (!Number.isInteger(ai) || ai < 0 || ai > HARD_MAX_TURNS + 1 || at === undefined) return err(400, "Invalid mark.");
      await env.DB.prepare("INSERT OR IGNORE INTO recording_meta (session_id, started_at) VALUES (?, ?)").bind(s.id, Date.now()).run();
      await env.DB.prepare("UPDATE recording_meta SET marks = json_set(COALESCE(marks, '{}'), ?, ?) WHERE session_id = ?")
        .bind(`$."${ai}"`, at, s.id).run();
      return json({ ok: true });
    }
    // chunk upload: raw body, ?seq=N
    const seqRaw = url.searchParams.get("seq");
    const seq = Number(seqRaw);
    if (seqRaw === null || !/^\d{1,5}$/.test(seqRaw) || seq > REC_MAX_SEQ) return err(400, "Invalid chunk number.");
    const mime = recMime(req.headers.get("content-type"));
    if (!mime) return err(415, "Unsupported audio type.");
    const cap = env.RECORDINGS ? REC_MAX_CHUNK_R2 : REC_MAX_CHUNK_D1;
    if (Number(req.headers.get("content-length") || 0) > cap) return err(413, "Recording chunk too large.", "chunk_too_large");
    const buf = await req.arrayBuffer();
    if (buf.byteLength === 0) return err(400, "Empty chunk.");
    if (buf.byteLength > cap) return err(413, "Recording chunk too large.", "chunk_too_large");
    // The size check and the write are one statement, so parallel uploads cannot pass the cap together.
    // (In R2 mode the index row reserves the bytes before the object is written.)
    const ins = await env.DB.prepare(
      `INSERT OR REPLACE INTO recording_chunks (session_id, seq, mime, bytes, data, created_at)
       SELECT ?, ?, ?, ?, ?, ?
       WHERE (SELECT COALESCE(SUM(bytes), 0) FROM recording_chunks WHERE session_id = ? AND seq != ?) + ? <= ?`,
    ).bind(s.id, seq, mime, buf.byteLength, env.RECORDINGS ? null : buf, Date.now(), s.id, seq, buf.byteLength, REC_MAX_TOTAL).run();
    if (!ins.meta?.changes) return err(413, "This recording has reached its maximum size.", "recording_full");
    if (env.RECORDINGS) {
      try {
        await env.RECORDINGS.put(recKey(s.id, seq), buf, { httpMetadata: { contentType: mime } });
      } catch (e) {
        await env.DB.prepare("DELETE FROM recording_chunks WHERE session_id = ? AND seq = ?").bind(s.id, seq).run();
        throw e;
      }
    }
    await env.DB.prepare("INSERT INTO recording_meta (session_id, mime, started_at) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET mime = CASE WHEN mime = '' THEN excluded.mime ELSE mime END")
      .bind(s.id, mime, Date.now()).run();
    return json({ ok: true, seq, bytes: buf.byteLength });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/finish$/)) && m === "POST") {
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Conversation not found.");
    const a = await getActivity(env, s.activity_code);
    if (!a) return err(404, "This activity was deleted.");
    ctx.waitUntil(stopLive(env, s));
    if (s.status === "evaluated") {
      return json({ status: s.status, feedback: studentFeedback(a.data, s.ai_evaluation) });
    }
    if (s.status === "active") {
      s.finished_at = now();
      await env.DB.prepare("UPDATE sessions SET status = 'finished', finished_at = ? WHERE id = ? AND status = 'active'")
        .bind(s.finished_at, s.id).run();
      s.status = "finished";
    }
    if (!s.transcript.some((x) => x.role === "student" && x.text.trim())) {
      return json({ status: "finished", feedback: null, note: "No answers were recorded." });
    }
    if (s.status === "evaluating") {
      return json({ status: "evaluating", feedback: null, note: "Your feedback is being prepared. Check again in a minute." });
    }
    // waitUntil keeps the evaluation running even if the student closes the tab.
    const job = runEvaluation(env, a, s);
    ctx.waitUntil(job.catch(() => {}));
    try {
      const ev = await job;
      if (!ev) return json({ status: "finished", feedback: null, note: "Your conversation is saved. Your teacher will review it." });
      return json({ status: "evaluated", feedback: studentFeedback(a.data, ev) });
    } catch (e) {
      console.error("evaluation failed", e);
      return json({ status: "finished", feedback: null, retryable: true, note: "Your conversation is saved, but the feedback could not be prepared. You can try again, or your teacher will review it." });
    }
  }

  // ---------- teacher ----------
  if (p.startsWith("/api/teacher/")) {
    await requireTeacher(req, env);

    if (p === "/api/teacher/check") {
      return json({ ok: true, mock: isMock(env), anthropicKey: !!env.ANTHROPIC_API_KEY,
        features: { elevenlabs: !!env.ELEVENLABS_API_KEY, liveavatar: !!env.LIVEAVATAR_API_KEY, liveavatarSandbox: env.LIVEAVATAR_SANDBOX === "1" } });
    }
    if (p === "/api/teacher/presets") {
      return json({
        presets: PRESETS, levels: LEVELS, formats: FORMATS,
        catalog: { traits: TRAITS, varieties: VARIETIES, grammar: GRAMMAR, functions: FUNCTIONS, relationships: RELATIONSHIPS, seniority: SENIORITY, scenes: SCENE_IDS, appearance: APPEARANCE },
      });
    }
    if (p === "/api/teacher/voices" && m === "GET") {
      if (!env.ELEVENLABS_API_KEY) return err(503, "ELEVENLABS_API_KEY is not configured.", "not_configured");
      return json(await listVoices(env));
    }
    if (p === "/api/teacher/tts" && m === "POST") {
      if (!env.ELEVENLABS_API_KEY) return err(503, "ELEVENLABS_API_KEY is not configured.", "not_configured");
      const b = await body(req, 8000);
      const text = str(b.text, 300) || "Bonjour ! Je suis ravie de faire votre connaissance.";
      if (!(await claimUsage(env, "tts_chars", Number(env.MAX_TTS_CHARS_PER_DAY || 200_000), text.length))) {
        return err(429, "Today's voice limit has been reached.", "daily_cap");
      }
      return synthesize(env, { text, persona: sanitizePersona(b.persona), rate: num(b.rate, 0.5, 1.5, 1) });
    }
    if (p === "/api/teacher/liveavatar" && m === "GET") {
      return json(await liveAvatarList(env));
    }
    if ((r = p.match(/^\/api\/teacher\/liveavatar\/voices\/([0-9a-f-]{36})\/preview$/)) && m === "GET") {
      return json(await liveAvatarVoicePreview(env, r[1]));
    }

    if (p === "/api/teacher/activities" && m === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT a.code, a.data, a.active, a.updated_at,
                (SELECT COUNT(*) FROM sessions s WHERE s.activity_code = a.code) AS n_sessions,
                (SELECT COUNT(*) FROM sessions s WHERE s.activity_code = a.code AND s.final_grade IS NULL
                   AND s.status IN ('finished','evaluated') AND s.turns > 0) AS n_to_grade
         FROM activities a ORDER BY a.updated_at DESC`,
      ).all();
      return json({
        activities: results.map((x) => {
          const d = JSON.parse(x.data);
          return { code: x.code, active: !!x.active, title: d.title, level: d.level, format: d.format, scene: d.scene,
            persona: d.persona ? { name: d.persona.name, role: d.persona.role } : null,
            updated_at: x.updated_at, n_sessions: x.n_sessions, n_to_grade: x.n_to_grade };
        }),
      });
    }

    if (p === "/api/teacher/activities" && m === "POST") {
      const b = await body(req);
      // New activities (and presets) record the whole conversation unless the editor says otherwise.
      if (b && typeof b === "object" && b.recordConversation === undefined) b.recordConversation = true;
      const data = sanitizeActivity(b);
      let code;
      for (let i = 0; i < 5; i++) {
        code = newCode();
        if (!(await env.DB.prepare("SELECT 1 FROM activities WHERE code = ?").bind(code).first())) break;
      }
      await env.DB.prepare("INSERT INTO activities (code, data, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)")
        .bind(code, JSON.stringify(data), now(), now()).run();
      return json({ code, activity: data });
    }

    if ((r = p.match(/^\/api\/teacher\/activities\/([A-Z0-9]{4,12})$/))) {
      const code = r[1];
      if (m === "GET") {
        const a = await getActivity(env, code);
        if (!a) return err(404, "Activity not found.");
        const ev = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE activity_code = ? AND ai_evaluation IS NOT NULL").bind(code).first();
        return json({ code, active: a.active, activity: a.data, evaluated: ev?.n || 0 });
      }
      if (m === "PUT") {
        const b = await body(req);
        const exists = await getActivity(env, code);
        if (!exists) return err(404, "Activity not found.");
        const data = sanitizeActivity(b.activity || b);
        const active = b.active === undefined ? exists.active : !!b.active;
        await env.DB.prepare("UPDATE activities SET data = ?, active = ?, updated_at = ?, opening_cache = NULL WHERE code = ?")
          .bind(JSON.stringify(data), active ? 1 : 0, now(), code).run();
        return json({ code, active, activity: data });
      }
      if (m === "DELETE") {
        await deleteRecordings(env, "SELECT id FROM sessions WHERE activity_code = ?", [code]);
        await env.DB.batch([
          env.DB.prepare("DELETE FROM audio_clips WHERE session_id IN (SELECT id FROM sessions WHERE activity_code = ?)").bind(code),
          env.DB.prepare("DELETE FROM sessions WHERE activity_code = ?").bind(code),
          env.DB.prepare("DELETE FROM activities WHERE code = ?").bind(code),
        ]);
        return json({ ok: true });
      }
    }

    if ((r = p.match(/^\/api\/teacher\/activities\/([A-Z0-9]{4,12})\/sessions$/)) && m === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT id, student_name, student_id, status, turns, started_at, finished_at, final_grade, graded_at,
                json_extract(ai_evaluation, '$.total') AS ai_total, json_extract(ai_evaluation, '$.max') AS ai_max,
                (SELECT COUNT(*) FROM sessions s2 WHERE s2.activity_code = sessions.activity_code AND s2.student_id != ''
                   AND lower(s2.student_id) = lower(sessions.student_id)) AS attempts
         FROM sessions WHERE activity_code = ? ORDER BY started_at DESC`,
      ).bind(r[1]).all();
      return json({ sessions: results });
    }

    if ((r = p.match(/^\/api\/teacher\/activities\/([A-Z0-9]{4,12})\/export\.csv$/)) && m === "GET") {
      const a = await getActivity(env, r[1]);
      if (!a) return err(404, "Activity not found.");
      const { results } = await env.DB.prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM audio_clips c WHERE c.session_id = s.id) AS n_clips
         FROM sessions s WHERE activity_code = ? ORDER BY student_name, started_at`,
      ).bind(r[1]).all();
      const crit = a.data.rubric;
      const max = crit.reduce((n, c) => n + c.max, 0);
      const header = ["Name", "Student number", "Started", "Finished", "Turns", "Typed turns", "Recordings", "Status",
        ...crit.map((c) => `${c.name} (AI /${c.max})`), `AI total /${max}`,
        ...crit.map((c) => `${c.name} (teacher /${c.max})`), `Final grade /${max}`, "Teacher comment"];
      const esc = (v) => {
        let s = v === null || v === undefined ? "" : String(v);
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula injection
        return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const rows = results.map((s) => {
        const ev = s.ai_evaluation ? JSON.parse(s.ai_evaluation) : null;
        const ts = s.teacher_scores ? JSON.parse(s.teacher_scores) : {};
        const tr = JSON.parse(s.transcript || "[]");
        const typedN = tr.filter((x) => x.role === "student" && x.typed).length;
        return [s.student_name, s.student_id, s.started_at, s.finished_at, s.turns, typedN, a.data.recordAudio ? s.n_clips : "", s.status,
          ...crit.map((c) => ev?.criteria?.find((x) => x.id === c.id)?.score ?? ""), ev?.total ?? "",
          ...crit.map((c) => ts?.[c.id] ?? ""), s.final_grade ?? "", s.teacher_comment ?? ""].map(esc).join(",");
      });
      const csv = "﻿" + [header.map(esc).join(","), ...rows].join("\r\n");
      return new Response(csv, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="speaking-${r[1]}.csv"`,
          "cache-control": "no-store",
        },
      });
    }

    if ((r = p.match(/^\/api\/teacher\/sessions\/([0-9a-f-]{36})$/))) {
      const s = await getSession(env, r[1]);
      if (!s) return err(404, "Conversation not found.");
      if (m === "GET") {
        const { results } = await env.DB.prepare("SELECT turn, mime, length(data) AS bytes FROM audio_clips WHERE session_id = ? ORDER BY turn").bind(s.id).all();
        const a = await getActivity(env, s.activity_code);
        const recording = await recordingInfo(env, s);
        return json({ session: s, audio: results, recording, rubric: a?.data.rubric || [], activity: a ? { code: a.code, title: a.data.title, level: a.data.level, focus: a.data.focus, recordAudio: a.data.recordAudio, recordConversation: a.data.recordConversation } : null });
      }
      if (m === "DELETE") {
        await deleteRecordings(env, "SELECT ?", [s.id]);
        await env.DB.batch([
          env.DB.prepare("DELETE FROM audio_clips WHERE session_id = ?").bind(s.id),
          env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(s.id),
        ]);
        return json({ ok: true });
      }
    }

    if ((r = p.match(/^\/api\/teacher\/sessions\/([0-9a-f-]{36})\/grade$/)) && m === "PUT") {
      const b = await body(req, 20_000);
      const s = await getSession(env, r[1]);
      if (!s) return err(404, "Conversation not found.");
      const a = await getActivity(env, s.activity_code);
      const scores = {};
      for (const c of a?.data.rubric || []) {
        if (b.scores && b.scores[c.id] !== undefined && b.scores[c.id] !== "" && b.scores[c.id] !== null) {
          scores[c.id] = num(b.scores[c.id], 0, c.max, 0);
        }
      }
      const finalGrade = num(b.finalGrade, 0, 1000, null);
      await env.DB.prepare("UPDATE sessions SET teacher_scores = ?, teacher_comment = ?, final_grade = ?, graded_at = ? WHERE id = ?")
        .bind(JSON.stringify(scores), str(b.comment, 5000), finalGrade, finalGrade === null ? null : now(), s.id).run();
      return json({ ok: true, scores, finalGrade });
    }

    if ((r = p.match(/^\/api\/teacher\/sessions\/([0-9a-f-]{36})\/evaluate$/)) && m === "POST") {
      const s = await getSession(env, r[1]);
      if (!s) return err(404, "Conversation not found.");
      const a = await getActivity(env, s.activity_code);
      if (!a) return err(404, "This activity was deleted.");
      if (s.status === "evaluating") return err(409, "An evaluation is already running for this conversation.", "busy");
      ctx.waitUntil(stopLive(env, s));
      const job = runEvaluation(env, a, s, { force: true });
      ctx.waitUntil(job.catch(() => {}));
      const ev = await job;
      if (!ev) return err(409, "An evaluation is already running for this conversation.", "busy");
      return json({ evaluation: ev });
    }

    if ((r = p.match(/^\/api\/teacher\/sessions\/([0-9a-f-]{36})\/recording$/)) && m === "GET") {
      const s = await getSession(env, r[1]);
      if (!s) return err(404, "Conversation not found.");
      return streamRecording(env, s, url.searchParams.get("download") === "1");
    }

    if ((r = p.match(/^\/api\/teacher\/sessions\/([0-9a-f-]{36})\/audio\/(\d+)$/)) && m === "GET") {
      const row = await env.DB.prepare("SELECT mime, data FROM audio_clips WHERE session_id = ? AND turn = ?")
        .bind(r[1], Number(r[2])).first();
      if (!row) return err(404, "No recording.");
      return new Response(new Uint8Array(row.data), { headers: { "content-type": row.mime, "cache-control": "no-store" } });
    }

    if (p === "/api/teacher/usage" && m === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM usage_daily ORDER BY day DESC LIMIT 30").all();
      const storage = await env.DB.prepare("SELECT COUNT(*) AS clips, COALESCE(SUM(length(data)), 0) AS bytes FROM audio_clips").first();
      const rec = await env.DB.prepare("SELECT COUNT(DISTINCT session_id) AS sessions, COUNT(*) AS chunks, COALESCE(SUM(bytes), 0) AS bytes FROM recording_chunks").first();
      storage.recordings = { sessions: rec?.sessions || 0, chunks: rec?.chunks || 0, bytes: rec?.bytes || 0, backend: env.RECORDINGS ? "r2" : "d1" };
      return json({ usage: results, storage, retentionDays: retentionDays(env) });
    }

    if (p === "/api/teacher/cleanup" && m === "POST") {
      const b = await body(req, 1000);
      const days = Math.round(num(b.days, 1, 3650, retentionDays(env)));
      return json(await cleanup(env, days, { audioOnly: !!b.audioOnly }));
    }

    return err(404, "Unknown route.");
  }

  return err(404, "Unknown route.");
}

const retentionDays = (env) => Math.round(num(env.RETENTION_DAYS, 1, 3650, 180));

// ---------------------------------------------------------------- whole-conversation recording

const recKey = (sid, seq) => `rec/${sid}/${String(seq).padStart(5, "0")}`;
// Accepts audio/webm, audio/mp4 and audio/ogg, with optional codecs. Returns a clean MIME string or "".
function recMime(v) {
  const t = String(v || "").toLowerCase().replace(/\s+/g, "").slice(0, 80);
  const mm = t.match(/^audio\/(webm|mp4|ogg)(;codecs=[a-z0-9.,"-]{1,40})?$/);
  return mm ? `audio/${mm[1]}${mm[2] ? mm[2].replace(/"/g, "") : ""}` : "";
}
// A position in the recording, in ms (finite, 0..4 h), or undefined.
function recMs(v) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > REC_MAX_MS) return undefined;
  return Math.round(v);
}
// recAt = {studentStartMs, studentEndMs, partnerStartMs}: stored on the student entry (recStart/recEnd) and on the
// AI line just before it (recStart = when its playback started).
function applyRecAt(transcript, entry, recAt) {
  if (!recAt || typeof recAt !== "object" || !entry) return;
  const st = recMs(recAt.studentStartMs), en = recMs(recAt.studentEndMs), ps = recMs(recAt.partnerStartMs);
  if (st !== undefined) entry.recStart = st;
  if (en !== undefined && (st === undefined || en >= st)) entry.recEnd = en;
  if (ps !== undefined) {
    const i = transcript.indexOf(entry);
    for (let j = i - 1; j >= 0; j--) {
      if (transcript[j].role === "ai") { if (transcript[j].recStart === undefined) transcript[j].recStart = ps; break; }
      if (transcript[j].role === "student") break;
    }
  }
}
// Summary for the teacher, and AI line marks merged into the transcript (s.transcript is modified).
async function recordingInfo(env, s) {
  const [meta, tot] = await Promise.all([
    env.DB.prepare("SELECT * FROM recording_meta WHERE session_id = ?").bind(s.id).first(),
    env.DB.prepare("SELECT COUNT(*) AS chunks, COALESCE(SUM(bytes), 0) AS bytes, MIN(mime) AS mime, MIN(seq) AS first, MAX(seq) AS last FROM recording_chunks WHERE session_id = ?").bind(s.id).first(),
  ]);
  let marks = {};
  try { marks = meta?.marks ? JSON.parse(meta.marks) : {}; } catch { marks = {}; }
  let ai = 0;
  for (const x of s.transcript) {
    if (x.role !== "ai") continue;
    const mk = marks[String(ai)];
    if (x.recStart === undefined && typeof mk === "number") x.recStart = mk;
    ai++;
  }
  if (!tot?.chunks) return null;
  return {
    chunks: tot.chunks, bytes: tot.bytes, mime: meta?.mime || tot.mime || "audio/webm",
    partnerAudio: meta?.partner_audio === "mixed" ? "mixed" : "mic-only",
    durationMs: meta?.duration_ms ?? null, finalized: !!meta?.finalized, resumed: !!meta?.resumed,
    // Chunks that never arrived (network trouble). Without the first one the file cannot be played.
    missingChunks: Math.max(0, (tot.last ?? 0) + 1 - tot.chunks), missingStart: tot.first !== 0,
  };
}
function recFileName(s, mime) {
  const slug = String(s.student_name || "student").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "student";
  const ext = /^audio\/mp4/.test(mime) ? "m4a" : /^audio\/ogg/.test(mime) ? "ogg" : "webm";
  return `${s.activity_code}-${slug}-${String(s.started_at || "").slice(0, 10)}.${ext}`;
}
// All chunks concatenated in seq order (timeslice chunks of one MediaRecorder run form one valid file).
async function streamRecording(env, s, download) {
  const { results: rows } = await env.DB.prepare("SELECT seq, bytes, data IS NULL AS inR2 FROM recording_chunks WHERE session_id = ? ORDER BY seq").bind(s.id).all();
  if (!rows.length) return err(404, "No recording for this conversation.");
  const meta = await env.DB.prepare("SELECT mime FROM recording_meta WHERE session_id = ?").bind(s.id).first();
  const mime = (meta?.mime || "audio/webm").split(";")[0];
  let i = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      while (i < rows.length) {
        const row = rows[i++];
        let bytes = null;
        if (row.inR2) {
          const obj = env.RECORDINGS ? await env.RECORDINGS.get(recKey(s.id, row.seq)) : null;
          if (obj) bytes = new Uint8Array(await obj.arrayBuffer());
        } else {
          const d = await env.DB.prepare("SELECT data FROM recording_chunks WHERE session_id = ? AND seq = ?").bind(s.id, row.seq).first();
          if (d?.data) bytes = new Uint8Array(d.data);
        }
        if (bytes && bytes.byteLength) { controller.enqueue(bytes); return; }
      }
      controller.close();
    },
  });
  const headers = { "content-type": mime, "cache-control": "no-store" };
  if (download) headers["content-disposition"] = `attachment; filename="${recFileName(s, mime)}"`;
  return new Response(stream, { headers });
}
// Deletes the recordings (R2 objects or D1 rows, and metadata) of the sessions selected by `idSql` (one column).
// Returns the number of sessions whose recording was deleted.
async function deleteRecordings(env, idSql, binds = []) {
  const { results: ids } = await env.DB.prepare(
    `SELECT DISTINCT session_id AS id FROM (SELECT session_id FROM recording_chunks UNION SELECT session_id FROM recording_meta)
     WHERE session_id IN (${idSql})`,
  ).bind(...binds).all();
  if (!ids.length) return 0;
  for (let k = 0; k < ids.length; k += 50) {
    const part = ids.slice(k, k + 50).map((x) => x.id);
    const qs = part.map(() => "?").join(",");
    if (env.RECORDINGS) {
      const { results: keys } = await env.DB.prepare(`SELECT session_id, seq FROM recording_chunks WHERE data IS NULL AND session_id IN (${qs})`).bind(...part).all();
      const list = keys.map((x) => recKey(x.session_id, x.seq));
      for (let j = 0; j < list.length; j += 1000) await env.RECORDINGS.delete(list.slice(j, j + 1000));
    }
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM recording_chunks WHERE session_id IN (${qs})`).bind(...part),
      env.DB.prepare(`DELETE FROM recording_meta WHERE session_id IN (${qs})`).bind(...part),
    ]);
  }
  return ids.length;
}

// Deletes recordings and conversations older than `days` days.
async function cleanup(env, days, { audioOnly = false } = {}) {
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  // Whole-conversation recordings of old sessions, and of sessions that no longer exist.
  const recDeleted = await deleteRecordings(env,
    "SELECT id FROM sessions WHERE started_at < ? UNION SELECT session_id FROM recording_meta WHERE session_id NOT IN (SELECT id FROM sessions) UNION SELECT session_id FROM recording_chunks WHERE session_id NOT IN (SELECT id FROM sessions)",
    [cutoff]);
  const stmts = [
    env.DB.prepare("DELETE FROM audio_clips WHERE session_id IN (SELECT id FROM sessions WHERE started_at < ?)").bind(cutoff),
  ];
  if (!audioOnly) stmts.push(env.DB.prepare("DELETE FROM sessions WHERE started_at < ?").bind(cutoff));
  stmts.push(env.DB.prepare("DELETE FROM counters WHERE expires < ?").bind(Math.floor(Date.now() / 1000)));
  const res = await env.DB.batch(stmts);
  return { ok: true, cutoff, clipsDeleted: res[0].meta?.changes ?? 0, recordingsDeleted: recDeleted, sessionsDeleted: audioOnly ? 0 : (res[1].meta?.changes ?? 0) };
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) {
      // Static files (public/) are served by the assets binding.
      return env.ASSETS.fetch(req);
    }
    try {
      return await route(req, env, ctx);
    } catch (e) {
      const turn = e.turn !== undefined ? { turn: e.turn, retryable: true } : {};
      if (e instanceof HttpError) return err(e.status, e.message, e.code, e.extra);
      // Errors from the voice and avatar modules carry their own status, code and English message.
      if (e && typeof e.status === "number" && typeof e.code === "string" && !(e instanceof Anthropic.APIError)) {
        return err(e.status, e.message, e.code);
      }
      if (e instanceof Anthropic.RateLimitError) return err(429, "The AI is very busy. Please try again in a moment.", "rate_limited", turn);
      if (e instanceof Anthropic.AuthenticationError) return err(503, "The server's Anthropic API key is invalid: please tell your teacher.", "bad_key", turn);
      if (e instanceof Anthropic.APIConnectionTimeoutError) return err(504, "The AI took too long to answer. Please try again.", "timeout", turn);
      if (e instanceof Anthropic.APIError) {
        console.error("Anthropic API error", e.status, e.message);
        return err(502, "The AI is not answering right now. Please try again.", "ai_error", turn);
      }
      console.error(e);
      return err(500, "Internal error.", "internal", turn);
    }
  },

  // Daily clean-up (cron in wrangler.toml): removes data older than RETENTION_DAYS.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(cleanup(env, retentionDays(env)));
  },
};
