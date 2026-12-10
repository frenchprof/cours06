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
  if (n === 0) return "Bonjour ! On commence ? Présente-toi, s'il te plaît.";
  const last = transcript[transcript.length - 1];
  if (last && last.role === "student" && !last.text.trim()) {
    return "Pardon, je n'ai pas bien compris. Tu peux répéter ?";
  }
  if (note && /last turn/i.test(note)) return "Merci beaucoup pour cette conversation. Au revoir et bonne journée ! [FIN]";
  if (last && /au revoir/i.test(last.text) && n >= (activity.minTurns || 0)) {
    return "Au revoir, à bientôt ! [FIN]";
  }
  return LINES[(n - 1) % LINES.length];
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
      justification: `(Évaluation de test) ${student.length} tours, ${words} mots.`,
      evidence: student.slice(0, 2).map((m) => m.text.slice(0, 80)),
    };
  }
  return {
    criteria,
    strengths: ["Vous avez participé à l'échange du début à la fin."],
    improvements: ["Développez davantage vos réponses avec des exemples."],
    errors: student.length ? [{ quote: student[0].text.slice(0, 60), correction: "(test)", explanation: "Exemple de correction générée en mode test.", category: "autre" }] : [],
    pronunciation_notes: "Mode test : aucune analyse réelle.",
    comment_student: "Ceci est un commentaire de test. Bravo pour ta participation !",
    comment_teacher: "Évaluation générée en mode test (MOCK_AI=1), sans appel à l'IA.",
    reliability: "faible",
    reliability_reason: "Mode test.",
  };
}
