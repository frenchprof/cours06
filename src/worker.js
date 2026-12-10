import Anthropic from "@anthropic-ai/sdk";
import { PRESETS, LEVELS, FORMATS } from "./presets.js";
import {
  conversationSystemPrompt, WRAP_UP_NOTE, FINAL_NOTE, helpPrompt,
  evaluationPrompt, evaluationSchema,
} from "./prompts.js";
import { mockReply, mockEvaluation, mockHelp } from "./mock.js";

const HARD_MAX_TURNS = 40;          // student turns per session, whatever the activity says
const MAX_TURN_CHARS = 1500;        // one student utterance
const MAX_AUDIO_BYTES = 1_500_000;  // one recorded utterance
const MAX_HELP_PER_SESSION = 30;
const END_MARK = /\s*\[FIN\]\s*/gi;

// ---------------------------------------------------------------- helpers

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
const err = (status, message, code = "error") => json({ error: message, code }, status);
const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);

class HttpError extends Error {
  constructor(status, message, code = "error") { super(message); this.status = status; this.code = code; }
}

async function body(req, limit = 200_000) {
  const text = await req.text();
  if (text.length > limit) throw new HttpError(413, "Requête trop volumineuse.");
  try { return text ? JSON.parse(text) : {}; } catch { throw new HttpError(400, "JSON invalide."); }
}

function str(v, max = 2000) { return typeof v === "string" ? v.slice(0, max).trim() : ""; }
function num(v, lo, hi, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}
function oneOf(v, list, dflt) { return list.includes(v) ? v : dflt; }

function newCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

async function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function requireTeacher(req, env) {
  if (!env.TEACHER_PASSWORD) throw new HttpError(503, "TEACHER_PASSWORD n'est pas configuré sur le serveur.", "not_configured");
  const h = req.headers.get("authorization") || "";
  const given = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!given || !(await timingSafeEqual(given, env.TEACHER_PASSWORD))) {
    throw new HttpError(401, "Mot de passe enseignant incorrect.", "unauthorized");
  }
}

// Normalises an activity coming from the teacher editor. Unknown fields are dropped.
export function sanitizeActivity(input) {
  const a = input || {};
  const rubric = (Array.isArray(a.rubric) ? a.rubric : [])
    .slice(0, 12)
    .map((c, i) => ({
      id: (str(c.id || c.name, 40).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || `c${i + 1}`),
      name: str(c.name, 120) || `Critère ${i + 1}`,
      description: str(c.description, 1200),
      max: num(c.max, 0.5, 100, 5),
    }));
  // ids must be unique for the JSON schema
  const seen = new Set();
  for (const c of rubric) { while (seen.has(c.id)) c.id += "_"; seen.add(c.id); }
  return {
    title: str(a.title, 160) || "Activité orale",
    level: oneOf(a.level, LEVELS, "B1"),
    format: oneOf(a.format, Object.keys(FORMATS), "free"),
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
    minTurns: Math.round(num(a.minTurns, 0, HARD_MAX_TURNS, 6)),
    maxTurns: Math.round(num(a.maxTurns, 2, HARD_MAX_TURNS, 20)),
    timeLimitMin: num(a.timeLimitMin, 1, 60, 10),
    showAiText: oneOf(a.showAiText, ["always", "on_request", "never"], "on_request"),
    allowTyping: !!a.allowTyping,
    allowEnglishHelp: !!a.allowEnglishHelp,
    recordAudio: !!a.recordAudio,
    feedbackToStudent: oneOf(a.feedbackToStudent, ["none", "comments", "full"], "comments"),
    pronunciation: a.pronunciation !== false,
    rubric: rubric.length ? rubric : [{ id: "global", name: "Performance globale", description: "", max: 20 }],
  };
}

// What a student may see about an activity.
function publicActivity(code, a) {
  return {
    code,
    title: a.title, level: a.level, format: a.format, formatLabel: FORMATS[a.format],
    aiRole: a.aiRole, studentRole: a.studentRole,
    studentInstructions: a.studentInstructions, studentInstructionsEn: a.studentInstructionsEn,
    goals: a.goals,
    speechRate: a.speechRate, minTurns: a.minTurns, maxTurns: a.maxTurns, timeLimitMin: a.timeLimitMin,
    showAiText: a.showAiText, allowTyping: a.allowTyping, allowEnglishHelp: a.allowEnglishHelp,
    recordAudio: a.recordAudio, feedbackToStudent: a.feedbackToStudent,
    rubric: a.rubric.map(({ name, max, description }) => ({ name, max, description })),
  };
}

async function getActivity(env, code) {
  const row = await env.DB.prepare("SELECT code, data, active FROM activities WHERE code = ?")
    .bind(String(code || "").toUpperCase()).first();
  if (!row) return null;
  return { code: row.code, active: !!row.active, data: sanitizeActivity(JSON.parse(row.data)) };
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

async function bumpUsage(env, field) {
  await env.DB.prepare(
    `INSERT INTO usage_daily (day, ${field}) VALUES (?, 1)
     ON CONFLICT(day) DO UPDATE SET ${field} = ${field} + 1`,
  ).bind(today()).run();
}

async function usageToday(env) {
  return (await env.DB.prepare("SELECT sessions, ai_calls FROM usage_daily WHERE day = ?").bind(today()).first())
    || { sessions: 0, ai_calls: 0 };
}

// ---------------------------------------------------------------- Claude

const isMock = (env) => env.MOCK_AI === "1" || env.MOCK_AI === 1 || env.MOCK_AI === true;

async function callClaude(env, { system, messages, maxTokens, effort, schema, model }) {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, "ANTHROPIC_API_KEY n'est pas configuré sur le serveur.", "not_configured");
  const used = await usageToday(env);
  const cap = Number(env.MAX_AI_CALLS_PER_DAY || 3000);
  if (used.ai_calls >= cap) throw new HttpError(429, "La limite quotidienne d'utilisation est atteinte. Réessayez demain ou prévenez votre enseignant(e).", "daily_cap");
  await bumpUsage(env, "ai_calls");

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 90_000 });
  const params = {
    model: model || env.CHAT_MODEL || "claude-opus-5-5",
    max_tokens: maxTokens,
    cache_control: { type: "ephemeral" },
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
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
    if (e instanceof Anthropic.BadRequestError) {
      // Some models do not accept server-side fallbacks: retry once without them.
      res = await client.messages.create(params);
    } else {
      throw e;
    }
  }
  if (res.stop_reason === "refusal") throw new HttpError(502, "L'IA a refusé de répondre à ce message.", "refusal");
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  if (!text) throw new HttpError(502, "Réponse vide de l'IA.", "empty");
  return text;
}

function cleanSpoken(text) {
  return text
    .replace(/\*\*?|__|#+\s|`/g, "")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/^"+|"+$/g, "")
    .trim();
}

function toMessages(transcript) {
  // Claude needs the first message to be from the user; the teacher's opening line is an assistant turn.
  const msgs = [{ role: "user", content: "[La conversation commence. Parle en premier, en restant dans ton rôle.]" }];
  for (const m of transcript) {
    if (m.role === "ai") msgs.push({ role: "assistant", content: m.text });
    else if (m.role === "student") {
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
  const raw = await callClaude(env, {
    system: conversationSystemPrompt(activity),
    messages,
    maxTokens: 4000,
    effort: env.CHAT_EFFORT || "low",
  });
  return raw;
}

async function evaluate(env, activity, session) {
  const helpCount = session.transcript.filter((m) => m.role === "help").length;
  let result;
  if (isMock(env)) {
    result = mockEvaluation(activity, session.transcript);
  } else {
    const text = await callClaude(env, {
      system: "You assess oral French performances for a university teacher. Reply only with the requested JSON.",
      messages: [{ role: "user", content: evaluationPrompt(activity, session, session.transcript, helpCount) }],
      maxTokens: 16000,
      effort: env.EVAL_EFFORT || "medium",
      schema: evaluationSchema(activity.rubric),
      model: env.EVAL_MODEL || env.CHAT_MODEL || "claude-opus-5-5",
    });
    try { result = JSON.parse(text); } catch { throw new HttpError(502, "Évaluation illisible.", "bad_eval"); }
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
  return {
    criteria, total, max,
    strengths: (result.strengths || []).map((s) => str(s, 500)).slice(0, 6),
    improvements: (result.improvements || []).map((s) => str(s, 500)).slice(0, 6),
    errors: (result.errors || []).slice(0, 10).map((e) => ({
      quote: str(e.quote, 300), correction: str(e.correction, 300),
      explanation: str(e.explanation, 500), category: str(e.category, 30),
    })),
    pronunciation_notes: activity.pronunciation ? str(result.pronunciation_notes, 2000) : "",
    comment_student: str(result.comment_student, 3000),
    comment_teacher: str(result.comment_teacher, 3000),
    reliability: str(result.reliability, 20),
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
  };
  if (activity.feedbackToStudent === "full") {
    fb.criteria = ev.criteria.map(({ name, max, score, justification }) => ({ name, max, score, justification }));
    fb.total = ev.total; fb.max = ev.max;
  }
  return fb;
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
    });
  }

  // ---------- student ----------
  if ((r = p.match(/^\/api\/activity\/([A-Za-z0-9]{4,12})$/)) && m === "GET") {
    const a = await getActivity(env, r[1]);
    if (!a || !a.active) return err(404, "Code d'activité introuvable ou activité fermée.", "not_found");
    return json(publicActivity(a.code, a.data));
  }

  if (p === "/api/sessions" && m === "POST") {
    const b = await body(req, 5000);
    const a = await getActivity(env, b.code);
    if (!a || !a.active) return err(404, "Code d'activité introuvable ou activité fermée.", "not_found");
    const name = str(b.name, 100);
    if (!name) return err(400, "Indiquez votre nom.");
    const used = await usageToday(env);
    if (used.sessions >= Number(env.MAX_SESSIONS_PER_DAY || 400)) {
      return err(429, "Trop de conversations aujourd'hui. Réessayez demain.", "daily_cap");
    }
    await bumpUsage(env, "sessions");
    const id = crypto.randomUUID();
    const transcript = [];
    let opening = a.data.openingLine;
    if (!opening) {
      opening = await aiTurn(env, a.data, [], null);
    }
    opening = cleanSpoken(opening.replace(END_MARK, " "));
    transcript.push({ role: "ai", text: opening, t: now() });
    await env.DB.prepare(
      `INSERT INTO sessions (id, activity_code, student_name, student_id, status, transcript, turns, started_at, client_info)
       VALUES (?, ?, ?, ?, 'active', ?, 0, ?, ?)`,
    ).bind(id, a.code, name, str(b.studentId, 60), JSON.stringify(transcript), now(), str(b.clientInfo, 300)).run();
    return json({ sessionId: id, activity: publicActivity(a.code, a.data), opening });
  }

  // Lets a student resume after a page reload (the session id acts as the key).
  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})$/)) && m === "GET") {
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Session introuvable.");
    const a = await getActivity(env, s.activity_code);
    if (!a) return err(404, "Activité supprimée.");
    const elapsedMin = (Date.now() - new Date(s.started_at).getTime()) / 60000;
    return json({
      sessionId: s.id, status: s.status, turns: s.turns,
      elapsedMin: Math.round(elapsedMin * 10) / 10,
      activity: publicActivity(a.code, a.data),
      transcript: s.transcript.filter((x) => x.role !== "help").map(({ role, text }) => ({ role, text })),
      feedback: s.status === "evaluated" ? studentFeedback(a.data, s.ai_evaluation) : null,
    });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/turn$/)) && m === "POST") {
    const b = await body(req, 10_000);
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Session introuvable.");
    if (s.status !== "active") return err(409, "Cette conversation est terminée.", "ended");
    const a = await getActivity(env, s.activity_code);
    if (!a) return err(404, "Activité supprimée.");
    const act = a.data;
    const text = str(b.text, MAX_TURN_CHARS);
    const typed = !!b.typed && act.allowTyping;
    const last = s.transcript[s.transcript.length - 1];
    const isRetry = !!b.retry && last && last.role === "student" && last.text === text;
    const turns = isRetry ? s.turns : s.turns + 1;
    const elapsedMin = (Date.now() - new Date(s.started_at).getTime()) / 60000;
    const maxTurns = Math.min(act.maxTurns, HARD_MAX_TURNS);

    if (elapsedMin > act.timeLimitMin + 5) {
      return err(409, "Le temps est écoulé.", "time_up");
    }
    if (!isRetry) s.transcript.push({
      role: "student", text, t: now(), typed,
      confidence: typeof b.confidence === "number" ? Math.round(b.confidence * 100) / 100 : undefined,
      alternatives: Array.isArray(b.alternatives) ? b.alternatives.slice(0, 3).map((x) => str(x, 300)) : undefined,
    });

    let note = null;
    if (turns >= maxTurns || elapsedMin >= act.timeLimitMin) note = FINAL_NOTE;
    else if (turns >= maxTurns - 2 || elapsedMin >= act.timeLimitMin - 1.5) note = WRAP_UP_NOTE;

    let reply;
    try {
      reply = await aiTurn(env, act, s.transcript, note);
    } catch (e) {
      // keep the student's words even if the AI failed
      await env.DB.prepare("UPDATE sessions SET transcript = ?, turns = ? WHERE id = ?")
        .bind(JSON.stringify(s.transcript), turns, s.id).run();
      throw e;
    }
    let ended = /\[FIN\]/i.test(reply);
    reply = cleanSpoken(reply.replace(END_MARK, " "));
    if (note === FINAL_NOTE) ended = true;
    // Do not let the AI end the exchange before the teacher's minimum, unless time is up.
    if (ended && turns < act.minTurns && note !== FINAL_NOTE) ended = false;
    s.transcript.push({ role: "ai", text: reply, t: now() });
    if (ended) {
      await env.DB.prepare("UPDATE sessions SET transcript = ?, turns = ?, status = 'finished', finished_at = ? WHERE id = ?")
        .bind(JSON.stringify(s.transcript), turns, now(), s.id).run();
    } else {
      await env.DB.prepare("UPDATE sessions SET transcript = ?, turns = ? WHERE id = ?")
        .bind(JSON.stringify(s.transcript), turns, s.id).run();
    }
    return json({ reply, ended, turn: turns, maxTurns, elapsedMin: Math.round(elapsedMin * 10) / 10 });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/help$/)) && m === "POST") {
    const b = await body(req, 2000);
    const s = await getSession(env, r[1]);
    if (!s || s.status !== "active") return err(404, "Session introuvable ou terminée.");
    const a = await getActivity(env, s.activity_code);
    if (!a || !a.data.allowEnglishHelp) return err(403, "L'aide n'est pas activée pour cette activité.");
    const kind = b.kind === "hint" ? "hint" : "translate";
    const helps = s.transcript.filter((x) => x.role === "help").length;
    if (helps >= MAX_HELP_PER_SESSION) return err(429, "Limite d'aide atteinte pour cette conversation.");
    const lastAi = [...s.transcript].reverse().find((x) => x.role === "ai");
    if (!lastAi) return err(400, "Rien à traduire.");
    const text = isMock(env)
      ? mockHelp(kind, lastAi.text)
      : await callClaude(env, {
        system: "You help a learner of French during a spoken practice activity. Be brief.",
        messages: [{ role: "user", content: helpPrompt(a.data, lastAi.text, kind) }],
        maxTokens: 2000, effort: "low",
      });
    s.transcript.push({ role: "help", kind, text, t: now() });
    await env.DB.prepare("UPDATE sessions SET transcript = ? WHERE id = ?").bind(JSON.stringify(s.transcript), s.id).run();
    return json({ text });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/audio$/)) && m === "POST") {
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Session introuvable.");
    // The last clip may arrive just after the conversation ended.
    const lateMs = s.finished_at ? Date.now() - new Date(s.finished_at).getTime() : 0;
    if (s.status !== "active" && lateMs > 10 * 60 * 1000) return err(409, "Conversation terminée.", "ended");
    const a = await getActivity(env, s.activity_code);
    if (!a || !a.data.recordAudio) return err(403, "L'enregistrement n'est pas activé.");
    const turn = Math.round(num(url.searchParams.get("turn"), 1, HARD_MAX_TURNS, 0));
    if (turn < 1 || turn > s.turns + 1) return err(400, "Numéro de tour invalide.");
    if (s.status !== "active" && await env.DB.prepare("SELECT 1 FROM audio_clips WHERE session_id = ? AND turn = ?").bind(s.id, turn).first()) {
      return err(409, "Déjà enregistré.");
    }
    const mime = (req.headers.get("content-type") || "audio/webm").split(";")[0].slice(0, 40);
    if (!/^audio\/[a-z0-9.+-]+$/.test(mime)) return err(400, "Type audio invalide.");
    const buf = await req.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_AUDIO_BYTES) return err(413, "Enregistrement trop long.");
    await env.DB.prepare("INSERT OR REPLACE INTO audio_clips (session_id, turn, mime, data) VALUES (?, ?, ?, ?)")
      .bind(s.id, turn, mime, buf).run();
    return json({ ok: true });
  }

  if ((r = p.match(/^\/api\/sessions\/([0-9a-f-]{36})\/finish$/)) && m === "POST") {
    const s = await getSession(env, r[1]);
    if (!s) return err(404, "Session introuvable.");
    const a = await getActivity(env, s.activity_code);
    if (!a) return err(404, "Activité supprimée.");
    if (s.status === "evaluated") {
      return json({ status: s.status, feedback: studentFeedback(a.data, s.ai_evaluation) });
    }
    if (s.status === "active") {
      s.status = "finished"; s.finished_at = now();
      await env.DB.prepare("UPDATE sessions SET status = 'finished', finished_at = ? WHERE id = ? AND status = 'active'")
        .bind(s.finished_at, s.id).run();
    }
    if (s.turns === 0) return json({ status: "finished", feedback: null, note: "Aucune réponse enregistrée." });
    try {
      const ev = await evaluate(env, a.data, s);
      await env.DB.prepare("UPDATE sessions SET ai_evaluation = ?, status = 'evaluated' WHERE id = ?")
        .bind(JSON.stringify(ev), s.id).run();
      return json({ status: "evaluated", feedback: studentFeedback(a.data, ev) });
    } catch (e) {
      console.error("evaluation failed", e);
      return json({ status: "finished", feedback: null, note: "La conversation est enregistrée. L'évaluation sera faite plus tard par votre enseignant(e)." });
    }
  }

  // ---------- teacher ----------
  if (p.startsWith("/api/teacher/")) {
    await requireTeacher(req, env);

    if (p === "/api/teacher/check") return json({ ok: true, mock: isMock(env), anthropicKey: !!env.ANTHROPIC_API_KEY });
    if (p === "/api/teacher/presets") return json({ presets: PRESETS, levels: LEVELS, formats: FORMATS });

    if (p === "/api/teacher/activities" && m === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT a.code, a.data, a.active, a.updated_at,
                (SELECT COUNT(*) FROM sessions s WHERE s.activity_code = a.code) AS n_sessions,
                (SELECT COUNT(*) FROM sessions s WHERE s.activity_code = a.code AND s.final_grade IS NULL AND s.status = 'evaluated') AS n_to_grade
         FROM activities a ORDER BY a.updated_at DESC`,
      ).all();
      return json({
        activities: results.map((x) => {
          const d = JSON.parse(x.data);
          return { code: x.code, active: !!x.active, title: d.title, level: d.level, format: d.format, updated_at: x.updated_at, n_sessions: x.n_sessions, n_to_grade: x.n_to_grade };
        }),
      });
    }

    if (p === "/api/teacher/activities" && m === "POST") {
      const b = await body(req);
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
        if (!a) return err(404, "Activité introuvable.");
        return json({ code, active: a.active, activity: a.data });
      }
      if (m === "PUT") {
        const b = await body(req);
        const exists = await getActivity(env, code);
        if (!exists) return err(404, "Activité introuvable.");
        const data = sanitizeActivity(b.activity || b);
        const active = b.active === undefined ? exists.active : !!b.active;
        await env.DB.prepare("UPDATE activities SET data = ?, active = ?, updated_at = ? WHERE code = ?")
          .bind(JSON.stringify(data), active ? 1 : 0, now(), code).run();
        return json({ code, active, activity: data });
      }
      if (m === "DELETE") {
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
                json_extract(ai_evaluation, '$.total') AS ai_total, json_extract(ai_evaluation, '$.max') AS ai_max
         FROM sessions WHERE activity_code = ? ORDER BY started_at DESC`,
      ).bind(r[1]).all();
      return json({ sessions: results });
    }

    if ((r = p.match(/^\/api\/teacher\/activities\/([A-Z0-9]{4,12})\/export\.csv$/)) && m === "GET") {
      const a = await getActivity(env, r[1]);
      if (!a) return err(404, "Activité introuvable.");
      const { results } = await env.DB.prepare(
        "SELECT * FROM sessions WHERE activity_code = ? ORDER BY student_name, started_at",
      ).bind(r[1]).all();
      const crit = a.data.rubric;
      const max = crit.reduce((n, c) => n + c.max, 0);
      const header = ["Nom", "Matricule", "Début", "Fin", "Tours", "Statut",
        ...crit.map((c) => `${c.name} (IA /${c.max})`), `Total IA /${max}`,
        ...crit.map((c) => `${c.name} (enseignant /${c.max})`), `Note finale /${max}`, "Commentaire enseignant"];
      const esc = (v) => {
        let s = v === null || v === undefined ? "" : String(v);
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula injection
        return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const rows = results.map((s) => {
        const ev = s.ai_evaluation ? JSON.parse(s.ai_evaluation) : null;
        const ts = s.teacher_scores ? JSON.parse(s.teacher_scores) : {};
        return [s.student_name, s.student_id, s.started_at, s.finished_at, s.turns, s.status,
          ...crit.map((c) => ev?.criteria?.find((x) => x.id === c.id)?.score ?? ""), ev?.total ?? "",
          ...crit.map((c) => ts?.[c.id] ?? ""), s.final_grade ?? "", s.teacher_comment ?? ""].map(esc).join(",");
      });
      const csv = "﻿" + [header.map(esc).join(","), ...rows].join("\r\n");
      return new Response(csv, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="oral-${r[1]}.csv"`,
          "cache-control": "no-store",
        },
      });
    }

    if ((r = p.match(/^\/api\/teacher\/sessions\/([0-9a-f-]{36})$/))) {
      const s = await getSession(env, r[1]);
      if (!s) return err(404, "Session introuvable.");
      if (m === "GET") {
        const { results } = await env.DB.prepare("SELECT turn, mime, length(data) AS bytes FROM audio_clips WHERE session_id = ? ORDER BY turn").bind(s.id).all();
        const a = await getActivity(env, s.activity_code);
        return json({ session: s, audio: results, rubric: a?.data.rubric || [] });
      }
      if (m === "DELETE") {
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
      if (!s) return err(404, "Session introuvable.");
      const a = await getActivity(env, s.activity_code);
      const scores = {};
      for (const c of a?.data.rubric || []) {
        if (b.scores && b.scores[c.id] !== undefined && b.scores[c.id] !== "" && b.scores[c.id] !== null) {
          scores[c.id] = num(b.scores[c.id], 0, c.max, 0);
        }
      }
      const finalGrade = b.finalGrade === "" || b.finalGrade === null || b.finalGrade === undefined
        ? null : num(b.finalGrade, 0, 1000, null);
      await env.DB.prepare("UPDATE sessions SET teacher_scores = ?, teacher_comment = ?, final_grade = ?, graded_at = ? WHERE id = ?")
        .bind(JSON.stringify(scores), str(b.comment, 5000), finalGrade, finalGrade === null ? null : now(), s.id).run();
      return json({ ok: true, scores, finalGrade });
    }

    if ((r = p.match(/^\/api\/teacher\/sessions\/([0-9a-f-]{36})\/evaluate$/)) && m === "POST") {
      const s = await getSession(env, r[1]);
      if (!s) return err(404, "Session introuvable.");
      const a = await getActivity(env, s.activity_code);
      if (!a) return err(404, "Activité supprimée.");
      if (s.status === "active") {
        s.finished_at = now();
        await env.DB.prepare("UPDATE sessions SET status = 'finished', finished_at = ? WHERE id = ?").bind(s.finished_at, s.id).run();
      }
      const ev = await evaluate(env, a.data, s);
      await env.DB.prepare("UPDATE sessions SET ai_evaluation = ?, status = 'evaluated' WHERE id = ?").bind(JSON.stringify(ev), s.id).run();
      return json({ evaluation: ev });
    }

    if ((r = p.match(/^\/api\/teacher\/sessions\/([0-9a-f-]{36})\/audio\/(\d+)$/)) && m === "GET") {
      const row = await env.DB.prepare("SELECT mime, data FROM audio_clips WHERE session_id = ? AND turn = ?")
        .bind(r[1], Number(r[2])).first();
      if (!row) return err(404, "Pas d'enregistrement.");
      return new Response(new Uint8Array(row.data), { headers: { "content-type": row.mime, "cache-control": "no-store" } });
    }

    if (p === "/api/teacher/usage" && m === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM usage_daily ORDER BY day DESC LIMIT 30").all();
      return json({ usage: results });
    }

    return err(404, "Route inconnue.");
  }

  return err(404, "Route inconnue.");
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
      if (e instanceof HttpError) return err(e.status, e.message, e.code);
      if (e instanceof Anthropic.RateLimitError) return err(429, "L'IA est très sollicitée. Réessayez dans un instant.", "rate_limited");
      if (e instanceof Anthropic.AuthenticationError) return err(503, "Clé API Anthropic invalide : prévenez votre enseignant(e).", "bad_key");
      if (e instanceof Anthropic.APIError) {
        console.error("Anthropic API error", e.status, e.message);
        return err(502, "L'IA ne répond pas pour le moment. Réessayez.", "ai_error");
      }
      console.error(e);
      return err(500, "Erreur interne.", "internal");
    }
  },
};
