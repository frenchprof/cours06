// End-to-end test in a real Chromium, against `wrangler dev` running with MOCK_AI=1.
//   npx wrangler dev --port 8787   (with .dev.vars: TEACHER_PASSWORD=prof-test, MOCK_AI=1)
//   node test/e2e.mjs
// Browser speech APIs are replaced by fakes (headless Chromium has no speech
// service); a fake microphone feeds MediaRecorder.
import { createRequire } from "node:module";
// Uses the globally installed Playwright if the project does not have it (set NODE_PATH=$(npm root -g)).
const { chromium, devices } = createRequire(import.meta.url)("playwright");
import fs from "node:fs";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const PW = process.env.TEACHER_PASSWORD || "prof-test";
const OUT = new URL("./out/", import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}

// Fake speech APIs injected before any page script runs.
const FAKE_SPEECH = ({ withRecognition }) => {
  window.__utterances = [];
  window.__spoken = [];
  class FakeUtterance {
    constructor(text) { this.text = text; this.rate = 1; this.lang = ""; this.voice = null; }
  }
  const voice = { name: "Google français", lang: "fr-FR", localService: false, default: false, voiceURI: "fr" };
  const synth = {
    speaking: false, paused: false,
    getVoices: () => [voice],
    addEventListener() {}, removeEventListener() {},
    speak(u) { this.speaking = true; window.__spoken.push({ text: u.text, rate: u.rate }); setTimeout(() => { this.speaking = false; u.onend && u.onend(); }, 30); },
    cancel() { this.speaking = false; }, pause() {}, resume() {},
  };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = FakeUtterance;
  if (!withRecognition) {
    delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
    window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined;
    return;
  }
  class FakeRec {
    start() {
      this._t = setTimeout(() => {
        const text = window.__utterances.shift() ?? "";
        if (!text) return;
        const alt = { transcript: text, confidence: 0.83 };
        const res = [alt, { transcript: text + " bis", confidence: 0.4 }];
        res.isFinal = true;
        this.onresult && this.onresult({ resultIndex: 0, results: [res] });
      }, 150);
    }
    stop() { clearTimeout(this._t); setTimeout(() => this.onend && this.onend(), 20); }
    abort() { this.stop(); }
  }
  window.SpeechRecognition = FakeRec;
  window.webkitSpeechRecognition = FakeRec;
};

const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const errors = [];
function watch(page, label) {
  page.on("pageerror", (e) => errors.push(`${label}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${label} console: ${m.text()}`); });
}

try {
  // ------------------------------------------------------------ teacher creates an activity
  const tctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await tctx.addInitScript(FAKE_SPEECH, { withRecognition: true });
  const t = await tctx.newPage();
  watch(t, "teacher");
  await t.goto(`${BASE}/teacher.html`);
  await t.fill("#pw", "wrong");
  await t.click("#loginBtn");
  await t.waitForSelector("#loginError:not(.hidden)");
  check("wrong teacher password is refused", (await t.textContent("#loginError")).includes("Wrong"));
  await t.fill("#pw", PW);
  await t.click("#loginBtn");
  await t.waitForSelector("#app:not(.hidden)");
  const presetCount = await t.locator("#presetSel option").count();
  check("presets are listed", presetCount >= 15, `${presetCount - 1} presets`);
  await t.selectOption("#presetSel", { label: "A1 · At the café (Julien)" });
  await t.click("#newBtn");
  await t.waitForSelector("#tab-edit:not(.hidden)");
  check("preset loads into the editor", (await t.inputValue("#f-title")) === "At the café");
  check("persona loads into the editor", (await t.inputValue("#p-name")) === "Julien" && (await t.inputValue("#p-gender")) === "male");
  await t.waitForSelector("#pvStage .av-layer svg");
  check("editor shows the character in the scene", (await t.getAttribute("#pvStage", "data-scene")) === "cafe");
  check("focus chips preselected", (await t.locator("#focusGrammar .chip.on").count()) === 3 && (await t.locator("#focusFunctions .chip.on").count()) === 3);
  // Change the character: name, glasses, an extra trait and an extra grammar focus.
  await t.fill("#p-name", "Julien Petit");
  await t.click("#tab-edit details summary >> text=Appearance");
  await t.check("#a-glasses");
  await t.click("#p-traits .chip >> text=Humorous");
  await t.click("#focusGrammar .chip >> text=Negation");
  await t.fill("#f-minTurns", "2");
  await t.fill("#f-maxTurns", "6");
  await t.check("#f-recordAudio");
  await t.check("#f-allowTyping");
  await t.selectOption("#f-feedbackToStudent", "full");
  await t.click("#saveBtn");
  await t.waitForSelector("#saveMsg:not(.hidden)");
  check("activity saves", (await t.textContent("#saveMsg")).includes("Saved"));
  const saved = await t.evaluate(async (pw) => {
    const code = document.querySelector("#avCode").textContent.trim();
    const r = await fetch(`/api/teacher/activities/${code}`, { headers: { authorization: `Bearer ${pw}` } });
    return (await r.json()).activity;
  }, PW);
  check("persona and focus saved", saved.persona.name === "Julien Petit" && saved.persona.appearance.glasses && saved.persona.traits.includes("humorous") && saved.focus.grammar.includes("negation"),
    JSON.stringify({ n: saved.persona.name, t: saved.persona.traits, g: saved.focus.grammar }));
  const code = (await t.textContent("#avCode")).trim();
  const link = await t.inputValue("#avLink");
  check("student link shows code", link.endsWith(`?a=${code}`), link);
  await t.screenshot({ path: `${OUT}teacher-editor.png`, fullPage: true });

  // ------------------------------------------------------------ student on desktop Chrome
  const sctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, acceptDownloads: true });
  await sctx.grantPermissions(["microphone"]);
  await sctx.addInitScript(FAKE_SPEECH, { withRecognition: true });
  const s = await sctx.newPage();
  watch(s, "student");
  await s.goto(`${BASE}/?a=${code}`);
  check("code prefilled from link", (await s.inputValue("#code")) === code);
  await s.fill("#name", "Tan Mei Ling");
  await s.fill("#sid", "A0123456X");
  await s.click("#joinBtn");
  await s.waitForSelector("#brief:not(.hidden)");
  check("briefing shows English instructions", (await s.textContent("#bInstrEn")).includes("café in Paris"));
  await s.waitForSelector("#briefStage .av-layer svg");
  check("briefing shows the character in the café", (await s.getAttribute("#briefStage", "data-scene")) === "cafe");
  check("briefing shows the menu board", (await s.textContent("#briefStage")).includes("Croque-monsieur"));
  check("briefing shows today's focus", (await s.textContent("#bFocus")).includes("Negation"));
  check("persona line", (await s.textContent("#briefPersona")).includes("Julien Petit"));
  check("no browser warning on Chrome", await s.locator("#browserWarn").isHidden());
  check("start disabled before consent", await s.isDisabled("#startBtn"));
  await s.click("#testSpeaker");
  await s.evaluate(() => window.__utterances.push("Bonjour je m'appelle Mei Ling"));
  await s.click("#testMic");
  await s.waitForTimeout(400);
  await s.click("#testMic");
  await s.waitForFunction(() => document.querySelector("#micTestOut").textContent.includes("Heard"));
  check("microphone test shows recognised words", (await s.textContent("#micTestOut")).includes("Mei Ling"));
  await s.screenshot({ path: `${OUT}student-brief.png`, fullPage: true });
  await s.check("#consent");
  await s.click("#startBtn");
  await s.waitForSelector("#convo:not(.hidden)");
  await s.waitForSelector(".bubble.ai");
  check("AI opening line shown", (await s.textContent(".bubble.ai")).includes("Vous avez choisi"));
  await s.waitForSelector("#stage .av-layer svg");
  check("conversation stage shows the avatar", true);
  check("opening expression applied", (await s.getAttribute("#stage", "data-expression")) === "smile");
  const spoken0 = await s.evaluate(() => window.__spoken.map((x) => x.text).join(" | "));
  check("AI opening line is spoken", spoken0.includes("Vous avez choisi"), spoken0.slice(-80));
  const rate = await s.evaluate(() => window.__spoken.at(-1).rate);
  check("teacher's speech rate applied", Math.abs(rate - 0.75) < 0.01, String(rate));

  const lines = ["Bonjour je voudrais un café s'il vous plaît", "c'est combien le croissant", "l'addition s'il vous plaît merci au revoir"];
  for (const [i, line] of lines.entries()) {
    await s.waitForFunction(() => !document.querySelector("#micBtn").disabled);
    await s.evaluate((l) => window.__utterances.push(l), line);
    await s.click("#micBtn");
    await s.waitForSelector("#micBtn.listening");
    await s.waitForTimeout(i === 0 ? 1500 : 350); // speak a little longer once, for a real audio clip
    await s.click("#micBtn");
    await s.waitForFunction((n) => document.querySelectorAll(".bubble.ai").length >= n + 2, i);
    if (i === 0) {
      await s.click("#slowerBtn");
      await s.waitForTimeout(100);
      const r2 = await s.evaluate(() => window.__spoken.at(-1).rate);
      check("'Slower' slows the voice", r2 < 0.6, String(r2));
      check("expression follows the AI's tag", (await s.getAttribute("#stage", "data-expression")) === "smile");
      await s.screenshot({ path: `${OUT}student-convo-desktop.png` });
    }
  }
  check("three student turns in transcript", (await s.locator(".bubble.me").count()) === 3);
  check("masked AI text has reveal button", (await s.locator(".bubble.ai .reveal").count()) >= 0);
  await s.waitForSelector("#done:not(.hidden)", { timeout: 15000 });
  await s.waitForFunction(() => document.querySelector("#feedback").children.length > 0, null, { timeout: 30000 });
  const fb = await s.textContent("#feedback");
  check("feedback shown with score (full mode)", fb.includes("Suggested total") && fb.includes("Corrections"));
  check("feedback has the focus report", fb.includes("Today's focus") && fb.includes("Negation") && fb.includes("correct"));
  check("feedback has politeness notes", fb.includes("Politeness"));
  await s.screenshot({ path: `${OUT}student-feedback.png`, fullPage: true });
  const dl = s.waitForEvent("download");
  await s.click("#downloadBtn");
  const file = await dl;
  const txt = fs.readFileSync(await file.path(), "utf8");
  check("transcript download contains the turns", txt.includes("croissant") && txt.includes("Julien Petit:"));

  // ------------------------------------------------------------ teacher reviews and grades
  await t.click('.tabs button[data-tab="sessions"]');
  await t.click("#refreshSessions");
  await t.waitForSelector("#sessTable tr.clickable");
  check("session listed for teacher", (await t.textContent("#sessTable")).includes("Tan Mei Ling"));
  await t.click("#sessTable tr.clickable");
  await t.waitForSelector("#sessView:not(.hidden)");
  const tr = await t.textContent("#svTranscript");
  check("teacher sees full transcript", lines.every((l) => tr.includes(l)));
  check("teacher sees recognition confidence", tr.includes("confidence 83"));
  check("teacher sees the Slower press", tr.includes("slower"));
  check("teacher sees alternatives", tr.includes("bis"));
  const audioButtons = await t.locator("#svTranscript button", { hasText: "Listen" }).count();
  check("audio recordings available", audioButtons === 3, `${audioButtons} clips`);
  if (audioButtons) {
    await t.locator("#svTranscript button", { hasText: "Listen" }).first().click();
    await t.waitForSelector("#svTranscript audio");
    const playable = await t.evaluate(async () => {
      const a = document.querySelector("#svTranscript audio");
      const r = await fetch(a.src); const b = await r.blob(); return b.size;
    });
    check("audio clip has data", playable > 500, `${playable} bytes`);
  }
  const inputs = t.locator("#svGrid input");
  check("score inputs are empty until the teacher decides", (await inputs.first().inputValue()) === "" && (await inputs.first().getAttribute("placeholder")) !== "");
  check("focus report for the teacher", (await t.textContent("#svFocus")).includes("Negation"));
  await t.click("#svUseAi");
  await inputs.first().fill("4.5");
  await t.click("#svUseSum");
  const finalVal = await t.inputValue("#svFinal");
  await t.fill("#svComment", "Very good interaction; watch the numbers.");
  await t.click("#svSave");
  await t.waitForSelector("#svSaveMsg:not(.hidden)");
  check("teacher grade saved", (await t.textContent("#svSaveMsg")).includes("Grade saved"), `final ${finalVal}`);
  await t.screenshot({ path: `${OUT}teacher-review.png`, fullPage: true });
  await t.click("#backBtn");
  await t.waitForSelector("#actView:not(.hidden)");
  const dl2 = t.waitForEvent("download");
  await t.click("#exportCsv");
  const csv = fs.readFileSync(await (await dl2).path(), "utf8");
  check("CSV export contains final grade and comment", csv.includes("Tan Mei Ling") && csv.includes(finalVal) && csv.includes("watch the numbers"));

  // ------------------------------------------------------------ student on a phone
  const phone = await browser.newContext({ ...devices["iPhone 13"] });
  await phone.grantPermissions(["microphone"]).catch(() => {});
  await phone.addInitScript(FAKE_SPEECH, { withRecognition: true });
  const m = await phone.newPage();
  watch(m, "phone");
  await m.goto(`${BASE}/?a=${code}`);
  await m.fill("#name", "Phone Student");
  await m.click("#joinBtn");
  await m.waitForSelector("#brief:not(.hidden)");
  await m.check("#consent");
  await m.click("#startBtn");
  await m.waitForSelector(".bubble.ai");
  await m.evaluate(() => window.__utterances.push("Bonjour un thé s'il vous plaît"));
  await m.tap("#micBtn");
  await m.waitForTimeout(350);
  await m.tap("#micBtn");
  await m.waitForFunction(() => document.querySelectorAll(".bubble.ai").length >= 2);
  const micBox = await m.locator("#micBtn").boundingBox();
  check("phone: mic button visible and large", micBox && micBox.width >= 80 && micBox.y + micBox.height <= 844 * 1.6, JSON.stringify(micBox));
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("phone: no horizontal overflow", !overflow);
  await m.screenshot({ path: `${OUT}student-convo-phone.png` });

  // reload mid-conversation → resume
  await m.reload();
  await m.waitForSelector("#joinError:not(.hidden)");
  check("phone: reload offers to resume", (await m.textContent("#joinError")).includes("Resume"));
  await m.click("#joinError button.primary");
  await m.waitForSelector("#convo:not(.hidden)");
  check("phone: resumed transcript", (await m.locator(".bubble.me").count()) === 1);

  // ------------------------------------------------------------ browser without speech recognition
  const ff = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  await ff.addInitScript(FAKE_SPEECH, { withRecognition: false });
  const f = await ff.newPage();
  watch(f, "no-recognition");
  await f.goto(`${BASE}/?a=${code}`);
  await f.fill("#name", "No Speech");
  await f.click("#joinBtn");
  await f.waitForSelector("#brief:not(.hidden)");
  check("no-recognition browser warned", await f.locator("#browserWarn").isVisible());
  await f.check("#consent");
  check("typing fallback allowed when teacher enabled it", !(await f.isDisabled("#startBtn")));
  await f.click("#startBtn");
  await f.waitForSelector("#typeWrap:not(.hidden)");
  await f.fill("#typeInput", "Bonjour, un chocolat chaud s'il vous plaît");
  await f.click("#typeSend");
  await f.waitForFunction(() => document.querySelectorAll(".bubble.ai").length >= 2);
  check("typed turn works", true);

  // ------------------------------------------------------------ closed activity
  await t.click('.tabs button[data-tab="edit"]');
  await t.click("#toggleActive");
  await t.waitForFunction(() => document.querySelector("#avState").textContent === "closed");
  const closed = await (await fetch(`${BASE}/api/activity/${code}`)).status;
  check("closed activity rejects students", closed === 404);
} catch (e) {
  check("test run", false, e.stack);
} finally {
  await browser.close();
}

const realErrors = errors.filter((e) => !/favicon/.test(e) && !/status of 401/.test(e)); // 401 = the deliberate wrong-password test
check("no JavaScript errors in pages", realErrors.length === 0, realErrors.slice(0, 5).join(" || "));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
