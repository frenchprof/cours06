// Deterministic stand-in for Claude, used when MOCK_AI=1 (local testing,
// classroom rehearsals without spending API credits).

import { registerFor } from "./prompts.js";

// Follow-up questions, in tu and vous forms.
const FOLLOW = {
  vous: [
    "Et vous pouvez m'en dire un peu plus ?",
    "D'accord. Et pourquoi ?",
    "Très bien. Et ensuite ?",
    "Ah oui ? Vous avez un exemple ?",
    "Je vois. Et qu'est-ce que vous en pensez ?",
  ],
  tu: [
    "Et tu peux m'en dire un peu plus ?",
    "D'accord. Et pourquoi ?",
    "Très bien. Et ensuite ?",
    "Ah oui ? Tu as un exemple ?",
    "Je vois. Et qu'est-ce que tu en penses ?",
  ],
};

// Rehearsal replies repeat what the speech recogniser heard, so the teacher can check
// microphones and recognition without paying for the AI. They do not understand anything.
export function mockReply(activity, transcript, note) {
  const tu = registerFor(activity);
  const n = transcript.filter((m) => m.role === "student").length;
  if (n === 0) return `[smile] ${activity.openingLine || (tu === "tu" ? "Salut ! Comment ça va ?" : "Bonjour ! Comment allez-vous ?")}`;
  const last = transcript[transcript.length - 1];
  if (last && last.role === "student" && !last.text.trim()) {
    return `[concerned] Pardon, je n'ai pas bien compris. ${tu === "tu" ? "Tu peux" : "Vous pouvez"} répéter ?`;
  }
  if (note && /last turn/i.test(note)) return "[smile] Merci beaucoup. Au revoir et bonne journée ! [FIN]";
  if (note && /Do not end the conversation yet: the student has not spoken enough/.test(note)) {
    return `[smile] Avant de partir, ${tu === "tu" ? "dis-moi" : "dites-moi"} encore une chose.`;
  }
  if (last && /au revoir/i.test(last.text) && n >= (activity.minTurns || 0)) return "[smile] Au revoir, à bientôt ! [FIN]";
  const heard = (last?.text || "").trim().replace(/\s+/g, " ").slice(0, 120);
  const tags = ["smile", "surprised", "neutral", "smile", "skeptical"];
  const q = FOLLOW[tu][(n - 1) % FOLLOW[tu].length];
  return `[${tags[(n - 1) % tags.length]}] J'ai entendu : « ${heard} ». ${q}`;
}

export function mockHelp(kind, line) {
  return kind === "translate"
    ? `(test) English translation of: "${line}"`
    : "(test) Tip: answer with a short sentence. Ex. « J'aime … le week-end. » / « Le week-end, je … avec mes amis. »";
}

export function mockEvaluation(activity, transcript) {
  const student = transcript.filter((m) => m.role === "student");
  const words = student.reduce((n, m) => n + m.text.split(/\s+/).filter(Boolean).length, 0);
  const ratio = Math.min(1, words / 80);
  const criteria = {};
  for (const c of activity.rubric) {
    criteria[c.id] = {
      score: Math.round(c.max * (0.4 + 0.5 * ratio) * 2) / 2,
      justification: `(Test evaluation) ${student.length} turns, ${words} words.`,
      evidence: student.slice(0, 2).map((m) => m.text.slice(0, 80)),
    };
  }
  const focusGrammar = {};
  for (const id of activity.focus?.grammar || []) {
    focusGrammar[id] = { attempts: 2, correct: 1, examples: student.slice(0, 1).map((m) => ({ quote: m.text.slice(0, 60), ok: true, correction: "" })), comment: "(test) Used once correctly." };
  }
  const focusFunctions = {};
  for (const id of activity.focus?.functions || []) focusFunctions[id] = { achieved: "partly", evidence: "(test)" };
  return {
    criteria,
    focus_grammar: focusGrammar,
    focus_functions: focusFunctions,
    intercultural_notes: "(test) Greeted politely before ordering.",
    strengths: ["You took part in the exchange from start to finish."],
    improvements: ["Develop your answers with examples."],
    errors: student.length ? [{ quote: student[0].text.slice(0, 60), correction: "(test)", explanation: "Sample correction generated in test mode.", category: "other" }] : [],
    pronunciation_notes: "Test mode: no real analysis.",
    comment_student: "This is a test comment. Well done for taking part!",
    comment_teacher: "Evaluation generated in test mode (MOCK_AI=1), without calling the AI.",
    reliability: "low",
    reliability_reason: "Test mode.",
  };
}
