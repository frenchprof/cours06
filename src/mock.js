// Deterministic stand-in for Claude, used when MOCK_AI=1 (local testing,
// classroom rehearsals without spending API credits).

const LINES = [
  "D'accord ! Et qu'est-ce que tu aimes faire le week-end ?",
  "Ah, c'est intéressant. Tu peux m'en dire un peu plus ?",
  "Je comprends. Pourquoi est-ce que tu penses ça ?",
  "Très bien. Et avec qui est-ce que tu fais ça d'habitude ?",
  "Hmm, je ne suis pas sûr d'être d'accord. Tu as un exemple ?",
  "Ah oui ? Et c'était comment ?",
];

export function mockReply(activity, transcript, note) {
  const n = transcript.filter((m) => m.role === "student").length;
  if (n === 0) return "[smile] Bonjour ! On commence ? Présente-toi, s'il te plaît.";
  const last = transcript[transcript.length - 1];
  if (last && last.role === "student" && !last.text.trim()) {
    return "[concerned] Pardon, je n'ai pas bien compris. Tu peux répéter ?";
  }
  if (note && /last turn/i.test(note)) return "[smile] Merci beaucoup pour cette conversation. Au revoir et bonne journée ! [FIN]";
  if (note && /Do not end the conversation yet: the student has not spoken enough/.test(note)) return "[smile] Avant de partir, dis-moi : qu'est-ce que tu fais ce week-end ?";
  if (last && /au revoir/i.test(last.text) && n >= (activity.minTurns || 0)) {
    return "[smile] Au revoir, à bientôt ! [FIN]";
  }
  const tags = ["smile", "surprised", "neutral", "smile", "skeptical", "surprised"];
  return `[${tags[(n - 1) % tags.length]}] ${LINES[(n - 1) % LINES.length]}`;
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
