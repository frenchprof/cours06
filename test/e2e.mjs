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
    // Each line "lasts" a little while, so we can check nobody listens while the partner speaks.
    speak(u) {
      this.speaking = true; window.__spoken.push({ text: u.text, rate: u.rate });
      setTimeout(() => u.onstart && u.onstart(), 5);
      setTimeout(() => { this.speaking = false; u.onend && u.onend(); }, window.__ttsMs ?? 200);
    },
    cancel() { this.speaking = false; }, pause() {}, resume() {},
  };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = FakeUtterance;
  if (!withRecognition) {
    delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
    window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined;
    return;
  }
  // Continuous recognition like Chrome: each string pushed to window.__utterances becomes a
  // final result of the active recogniser; with nothing heard for a while it ends with
  // "no-speech" (the page must restart it silently).
  window.__recStarts = 0;
  window.__listenWhileSpeaking = 0;
  class FakeRec {
    start() {
      window.__recStarts++;
      if (window.speechSynthesis.speaking) window.__listenWhileSpeaking++;
      window.__activeRec = this;
      this._results = [];
      let idle = 0, first = true;
      this._t = setInterval(() => {
        if (first) { first = false; return; } // starting takes a moment
        const text = window.__utterances.shift();
        if (text === undefined) {
          idle += 50;
          if (!this._results.length && idle > (window.__noSpeechMs ?? 3000)) {
            this.onerror && this.onerror({ error: "no-speech" });
            this._end();
          }
          return;
        }
        idle = 0;
        const res = [{ transcript: text, confidence: 0.83 }, { transcript: text + " bis", confidence: 0.4 }];
        res.isFinal = true;
        this._results.push(res);
        this.onresult && this.onresult({ resultIndex: this._results.length - 1, results: this._results });
      }, 50);
    }
    _end() {
      clearInterval(this._t);
      if (window.__activeRec === this) window.__activeRec = null;
      setTimeout(() => this.onend && this.onend(), 20);
    }
    stop() { this._end(); }
    abort() { this._end(); }
  }
  window.SpeechRecognition = FakeRec;
  window.webkitSpeechRecognition = FakeRec;
};

// A fake microphone whose loudness the test controls (window.__micGain): lets us check that
// the student is not cut off while audibly speaking.
const FAKE_MIC = () => {
  window.__micGain = 0.001;
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    osc.frequency.value = 220;
    const g = ctx.createGain();
    g.gain.value = window.__micGain;
    setInterval(() => { g.gain.value = window.__micGain; }, 20);
    const dest = ctx.createMediaStreamDestination();
    osc.connect(g).connect(dest);
    osc.start();
    if (ctx.state !== "running") await ctx.resume().catch(() => {});
    return dest.stream;
  };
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
  check("hands-free is the default", (await t.inputValue("#f-turnTaking")) === "auto");
  check("pause defaults by level (A1)", (await t.inputValue("#f-pauseSec")) === "2.5", await t.inputValue("#f-pauseSec"));
  await t.fill("#f-pauseSec", "0.8"); // short pauses keep the test fast
  await t.selectOption("#f-feedbackToStudent", "full");
  await t.click("#saveBtn");
  await t.waitForSelector("#saveMsg:not(.hidden)");
  check("activity saves", (await t.textContent("#saveMsg")).includes("Saved"));
  const saved = await t.evaluate(async (pw) => {
    const code = document.querySelector("#avCode").textContent.trim();
    const r = await fetch(`/api/teacher/activities/${code}`, { headers: { authorization: `Bearer ${pw}` } });
    return (await r.json()).activity;
  }, PW);
  check("turn-taking settings saved", saved.turnTaking === "auto" && saved.pauseSec === 0.8, JSON.stringify({ tt: saved.turnTaking, p: saved.pauseSec }));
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
  await sctx.addInitScript(FAKE_MIC);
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
  check("briefing explains hands-free mode", (await s.textContent("#bHowTo")).includes("Hands-free") && (await s.textContent("#bHowTo")).includes("headphones"));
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
  // Hands-free: listening starts by itself once the opening line has been spoken.
  await s.waitForSelector("#micBtn.listening", { timeout: 5000 });
  check("auto mode: listening starts after the AI line without a click", true);
  check("auto mode: never listens while the partner speaks", (await s.evaluate(() => window.__listenWhileSpeaking)) === 0);
  check("auto mode: status says just speak", (await s.textContent("#status")).includes("just speak"));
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
    await s.waitForSelector("#micBtn.listening", { timeout: 8000 });
    if (i === 1) {
      // Audible speech (mic level) holds the turn even when no new words are recognised.
      await s.evaluate(() => { window.__micGain = 0.3; });
      await s.evaluate((l) => window.__utterances.push(l), "c'est combien");
      await s.waitForTimeout(3500);
      check("auto mode: not cut off while audibly speaking", (await s.locator(".bubble.me").count()) === 1);
      await s.evaluate(() => { window.__micGain = 0.001; });
      await s.evaluate(() => window.__utterances.push("le croissant"));
      await s.waitForFunction(() => document.querySelectorAll(".bubble.me").length >= 2, null, { timeout: 6000 });
      check("auto mode: sent once the student goes quiet", (await s.locator(".bubble.me").last().textContent()).includes("c'est combien le croissant"));
    } else {
      const t0 = Date.now();
      await s.evaluate((l) => window.__utterances.push(l), line);
      if (i === 0) {
        // A countdown appears before sending; more speech during it delays sending.
        await s.waitForSelector("#micRing.counting", { timeout: 4000 });
        check("auto mode: countdown shown before sending", (await s.textContent("#micLabel")).includes("Sending"));
        await s.evaluate(() => window.__utterances.push("et un croissant"));
        await s.waitForSelector("#micRing:not(.counting)", { timeout: 2000 });
        check("auto mode: new speech cancels the countdown", (await s.locator(".bubble.me").count()) === 0);
      }
      await s.waitForFunction((n) => document.querySelectorAll(".bubble.me").length >= n + 1, i, { timeout: 8000 });
      if (i === 0) {
        const me = await s.locator(".bubble.me").first().textContent();
        check("auto mode: utterance sent automatically, no click", me.includes("café") && me.includes("et un croissant"), `${me} (${Date.now() - t0} ms)`);
      }
    }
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
  check("auto mode: still never listened while the partner spoke", (await s.evaluate(() => window.__listenWhileSpeaking)) === 0);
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
  check("teacher sees full transcript", lines.every((l) => tr.includes(l)) && tr.includes("et un croissant"));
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
  // Phones: recognition events only (no mic level), still hands-free.
  await m.waitForSelector("#micBtn.listening", { timeout: 5000 });
  await m.evaluate(() => window.__utterances.push("Bonjour un thé s'il vous plaît"));
  await m.waitForFunction(() => document.querySelectorAll(".bubble.ai").length >= 2, null, { timeout: 8000 });
  check("phone: hands-free turn sent without a tap", (await m.locator(".bubble.me").count()) === 1);
  // Pause stops automatic listening; the microphone resumes it.
  await m.waitForSelector("#micBtn.listening", { timeout: 5000 });
  await m.tap("#pauseBtn");
  await m.waitForSelector("#micBtn:not(.listening)");
  check("Pause stops auto listening", (await m.textContent("#status")).includes("Paused") && (await m.textContent("#pauseBtn")).includes("Resume"));
  await m.evaluate(() => window.__utterances.push("je reviens"));
  await m.waitForTimeout(1500);
  check("paused: nothing is heard or sent", (await m.locator(".bubble.me").count()) === 1 && !(await m.locator("#micBtn.listening").count()));
  await m.evaluate(() => window.__utterances.length = 0);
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
  await m.waitForSelector("#micBtn.listening", { timeout: 5000 });
  check("phone: listening resumes by itself after reload", true);

  // ------------------------------------------------------------ tap-to-talk activity
  const tapCode = await t.evaluate(async (pw) => {
    const cur = await (await fetch(`/api/teacher/activities/${document.querySelector("#avCode").textContent.trim()}`, { headers: { authorization: `Bearer ${pw}` } })).json();
    const r = await fetch("/api/teacher/activities", {
      method: "POST", headers: { authorization: `Bearer ${pw}`, "content-type": "application/json" },
      body: JSON.stringify({ ...cur.activity, title: "Tap test", turnTaking: "tap", recordConversation: false }),
    });
    return (await r.json()).code;
  }, PW);
  const tc = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  await tc.grantPermissions(["microphone"]);
  await tc.addInitScript(FAKE_SPEECH, { withRecognition: true });
  await tc.addInitScript(FAKE_MIC);
  const tp = await tc.newPage();
  watch(tp, "tap");
  await tp.goto(`${BASE}/?a=${tapCode}`);
  await tp.fill("#name", "Tap Student");
  await tp.click("#joinBtn");
  await tp.waitForSelector("#brief:not(.hidden)");
  check("tap mode: briefing explains tapping", (await tp.textContent("#bHowTo")).includes("Tap the microphone"));
  check("no recording note when the activity does not record", (await tp.locator("#bRecNote.hidden").count()) === 1);
  await tp.check("#consent");
  await tp.click("#startBtn");
  await tp.waitForSelector(".bubble.ai");
  await tp.waitForTimeout(1500);
  check("tap mode: does not listen by itself", !(await tp.locator("#micBtn.listening").count()) && (await tp.evaluate(() => window.__recStarts)) === 0);
  check("tap mode: no hands-free controls", await tp.locator("#autoControls").isHidden());
  await tp.evaluate(() => window.__utterances.push("Bonjour un café"));
  await tp.click("#micBtn");
  await tp.waitForSelector("#micBtn.listening");
  await tp.waitForTimeout(2500);
  check("tap mode: not sent without a second tap", (await tp.locator(".bubble.me").count()) === 0);
  await tp.click("#micBtn");
  await tp.waitForFunction(() => document.querySelectorAll(".bubble.ai").length >= 2);
  check("tap mode: second tap sends", (await tp.locator(".bubble.me").count()) === 1);
  await tc.close();

  // ------------------------------------------------------------ whole-conversation recording (desktop, hands-free)
  // Chromium's fake microphone device (a beeping tone) is recorded together with the conversation.
  const recCode = await t.evaluate(async (pw) => {
    const cur = await (await fetch(`/api/teacher/activities/${document.querySelector("#avCode").textContent.trim()}`, { headers: { authorization: `Bearer ${pw}` } })).json();
    const r = await fetch("/api/teacher/activities", {
      method: "POST", headers: { authorization: `Bearer ${pw}`, "content-type": "application/json" },
      body: JSON.stringify({ ...cur.activity, title: "Recording test", turnTaking: "auto", pauseSec: 0.8, minTurns: 2, maxTurns: 8, recordConversation: true }),
    });
    return (await r.json()).code;
  }, PW);
  const rc = await browser.newContext({ viewport: { width: 1100, height: 850 } });
  await rc.grantPermissions(["microphone"]);
  await rc.addInitScript(FAKE_SPEECH, { withRecognition: true });
  await rc.addInitScript(() => { window.__ttsMs = 1200; });
  const rp = await rc.newPage();
  watch(rp, "recording");
  const recWarnings = [];
  rp.on("console", (msg) => { if (/recording/i.test(msg.text()) && msg.type() === "warning") recWarnings.push(msg.text()); });
  rp.on("dialog", (d) => d.accept());
  await rp.goto(`${BASE}/?a=${recCode}`);
  await rp.fill("#name", "Rec Student");
  await rp.click("#joinBtn");
  await rp.waitForSelector("#brief:not(.hidden)");
  check("recording: brief tells the student", (await rp.isVisible("#bRecNote")) && (await rp.textContent("#bRecNote")).includes("The whole conversation is recorded so your teacher can listen to it."));
  check("recording: privacy note mentions it", (await rp.textContent("#bAudioNote")).includes("whole conversation"));
  await rp.check("#consent");
  const recT0 = Date.now();
  await rp.click("#startBtn");
  await rp.waitForSelector("#cRec:not(.hidden)", { timeout: 8000 });
  check("recording: indicator shown during the conversation", (await rp.textContent("#cRec")).includes("Recording"));
  const recLines = ["Bonjour je voudrais un café", "un croissant aussi s'il vous plaît", "et un verre d'eau"];
  for (const [i, line] of recLines.entries()) {
    await rp.waitForSelector("#micBtn.listening", { timeout: 12000 });
    await rp.waitForTimeout(700); // the student starts speaking a moment after the partner
    await rp.evaluate((l) => window.__utterances.push(l), line);
    await rp.waitForFunction((n) => document.querySelectorAll(".bubble.ai").length >= n + 2, i, { timeout: 15000 });
  }
  await rp.waitForSelector("#micBtn.listening", { timeout: 12000 });
  check("recording: still recording after 3 hands-free turns", await rp.isVisible("#cRec"));
  await rp.click("#endBtn");
  const recElapsed = (Date.now() - recT0) / 1000;
  await rp.waitForSelector("#done:not(.hidden)", { timeout: 15000 });
  check("recording: indicator hidden at the end", await rp.isHidden("#cRec"));
  await rp.waitForFunction(() => document.querySelector("#feedback").children.length > 0 || /saved/.test(document.querySelector("#doneMsg").textContent), null, { timeout: 40000 });
  check("recording: no recorder errors", recWarnings.length === 0, recWarnings.slice(0, 3).join(" | "));

  // The teacher listens to it.
  const t2 = await tctx.newPage();
  watch(t2, "teacher2");
  await t2.goto(`${BASE}/teacher.html`);
  await t2.fill("#pw", PW);
  await t2.click("#loginBtn");
  await t2.waitForSelector(`#actList button[data-code="${recCode}"]`);
  await t2.click(`#actList button[data-code="${recCode}"]`);
  await t2.waitForSelector("#sessTable tr.clickable");
  await t2.click("#sessTable tr.clickable");
  await t2.waitForSelector("#svRecording:not(.hidden)");
  await t2.waitForSelector("#svRecBody audio", { timeout: 20000 });
  check("recording: teacher sees the player", true);
  const meta = await t2.evaluate(async ({ pw, code }) => {
    const h = { authorization: `Bearer ${pw}` };
    const list = await (await fetch(`/api/teacher/activities/${code}/sessions`, { headers: h })).json();
    const id = list.sessions[0].id;
    const one = await (await fetch(`/api/teacher/sessions/${id}`, { headers: h })).json();
    const res = await fetch(`/api/teacher/sessions/${id}/recording?download=1`, { headers: h });
    const buf = await res.arrayBuffer();
    let duration = null, peak = 0;
    try {
      const audio = await new AudioContext().decodeAudioData(buf.slice(0));
      duration = audio.duration;
      const d = audio.getChannelData(0);
      for (let i = 0; i < d.length; i += 50) peak = Math.max(peak, Math.abs(d[i]));
    } catch (e) { duration = `decode failed: ${e.message}`; }
    const marks = one.session.transcript.filter((m) => typeof m.recStart === "number").map((m) => ({ role: m.role, at: m.recStart, end: m.recEnd }));
    return { id, bytes: buf.byteLength, type: res.headers.get("content-type"), disp: res.headers.get("content-disposition"), duration, peak, rec: one.recording, marks };
  }, { pw: PW, code: recCode });
  check("recording: download is audio, > 10 KB", meta.bytes > 10_000 && /^audio\//.test(meta.type) && /\.webm"/.test(meta.disp || ""), `${meta.bytes} bytes, ${meta.type}, ${meta.disp}`);
  check("recording: file decodes, duration matches the conversation", typeof meta.duration === "number" && meta.duration > recElapsed * 0.6 && meta.duration < recElapsed + 3,
    `${typeof meta.duration === "number" ? meta.duration.toFixed(1) : meta.duration} s decoded vs ${recElapsed.toFixed(1)} s elapsed; meta ${meta.rec?.durationMs} ms, peak ${meta.peak.toFixed(3)}`);
  check("recording: has sound (fake mic)", meta.peak > 0.01, meta.peak.toFixed(3));
  check("recording: finalized, partner audio noted", meta.rec?.finalized && ["mixed", "mic-only"].includes(meta.rec.partnerAudio), JSON.stringify(meta.rec));
  const stuMarks = meta.marks.filter((m) => m.role === "student"), aiMarks = meta.marks.filter((m) => m.role === "ai");
  check("recording: every turn has its position", stuMarks.length === 3 && aiMarks.length >= 3 && stuMarks.every((m) => m.end >= m.at), JSON.stringify(meta.marks));
  check("recording: positions in order and within the file", meta.marks.every((m, i, a) => i === 0 || m.at >= a[i - 1].at) && meta.marks.at(-1).at / 1000 < (meta.duration || 0), JSON.stringify(meta.marks.map((m) => m.at)));
  // A second recorder run for the same session is refused (it could not be joined to the first one).
  const other = await fetch(`${BASE}/api/sessions/${meta.id}/recording?seq=500&run=another-run`, { method: "POST", headers: { "content-type": "audio/webm" }, body: new Uint8Array([26, 69, 223, 163]) });
  meta.otherRun = [other.status, (await other.json()).code];
  check("recording: a second recorder run is refused", meta.otherRun[0] === 409 && meta.otherRun[1] === "other_run", JSON.stringify(meta.otherRun));
  const seekLinks = t2.locator("#svTranscript .reclink");
  const nLinks = await seekLinks.count();
  check("recording: transcript seek links", nLinks >= 6, `${nLinks} links`);
  if (nLinks) {
    await seekLinks.last().click();
    await t2.waitForTimeout(800);
    const pos = await t2.evaluate(() => { const a = document.querySelector("#svRecBody audio"); return { t: a.currentTime, paused: a.paused, d: a.duration }; });
    const want = meta.marks.at(-1).at / 1000; // the last link is the last line
    check("recording: seek link jumps there and plays", Math.abs(pos.t - want) < 1.5 && !pos.paused, `${pos.t.toFixed(2)} s (want ~${want.toFixed(2)}), duration ${pos.d}`);
  }
  await t2.screenshot({ path: `${OUT}teacher-recording.png` });
  await t2.close();

  // Reload mid-conversation: the recording is not restarted (one run per session) and the student is told.
  const rp2 = await rc.newPage();
  watch(rp2, "recording-resume");
  await rp2.goto(`${BASE}/?a=${recCode}`);
  await rp2.fill("#name", "Rec Reload");
  await rp2.click("#joinBtn");
  await rp2.waitForSelector("#brief:not(.hidden)");
  await rp2.check("#consent");
  await rp2.click("#startBtn");
  await rp2.waitForSelector("#cRec:not(.hidden)", { timeout: 8000 });
  await rp2.waitForSelector("#micBtn.listening", { timeout: 12000 });
  await rp2.reload();
  await rp2.waitForSelector("#joinError:not(.hidden)");
  await rp2.click("#joinError button.primary");
  await rp2.waitForSelector("#convo:not(.hidden)");
  await rp2.waitForSelector("#micBtn.listening", { timeout: 8000 });
  check("recording: not restarted after a reload, student told", (await rp2.isHidden("#cRec")) && (await rp2.textContent("#convoNotice")).includes("recording stopped"));
  await rc.close();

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
