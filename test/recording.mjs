// Whole-conversation recording: API test (no browser) + recorder.js check in Chromium with a fake microphone.
//   npx wrangler dev --port 8787   (with .dev.vars: TEACHER_PASSWORD=prof-test, MOCK_AI=1)
//   NODE_PATH=$(npm root -g) node test/recording.mjs        (SKIP_BROWSER=1 for the API part only)
import { createRequire } from "node:module";
import { execSync } from "node:child_process";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const PW = process.env.TEACHER_PASSWORD || "prof-test";
const ROOT = new URL("..", import.meta.url).pathname;
const T = { authorization: `Bearer ${PW}`, "content-type": "application/json" };

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}
async function j(path, o = {}) {
  const res = await fetch(BASE + path, o);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const teacher = (path, method = "GET", body) => j(path, { method, headers: T, body: body ? JSON.stringify(body) : undefined });
const upload = (sid, seq, bytes, type = "audio/webm;codecs=opus") =>
  fetch(`${BASE}/api/sessions/${sid}/recording?seq=${seq}`, { method: "POST", headers: { "content-type": type }, body: bytes });
const fill = (n, v) => new Uint8Array(n).fill(v);
const sql = (q) => JSON.parse(execSync(`npx wrangler d1 execute oral-fle --local --json --command ${JSON.stringify(q)}`, { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString())[0].results;

async function newActivity(extra = {}) {
  const r = await teacher("/api/teacher/activities", "POST", { title: "Recording test", timeLimitMin: 5, ...extra });
  return r.data.code;
}
async function newSession(code, name = "Élodie Test") {
  const r = await j("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
  return r.data.sessionId;
}

// ---------------------------------------------------------------- API
const usage0 = await teacher("/api/teacher/usage");
const backend = usage0.data.storage?.recordings?.backend;
check("usage reports recording storage", !!backend, `backend ${backend}`);
const chunkCap = backend === "r2" ? 1_500_000 : 900_000;

const code = await newActivity();
const act = await teacher(`/api/teacher/activities/${code}`);
check("new activities record the conversation by default", act.data.activity?.recordConversation === true);
const pub = await j(`/api/activity/${code}`);
check("public activity exposes recordConversation", pub.data.recordConversation === true);

const sid = await newSession(code);
const parts = [fill(1000, 1), fill(2000, 2), fill(1500, 3)];
let ok = true;
for (let i = 0; i < 3; i++) ok = ok && (await upload(sid, i, parts[i])).ok;
check("3 chunks uploaded", ok);
// idempotent re-upload of seq 1 (replaced)
parts[1] = fill(2100, 9);
check("re-upload of the same seq accepted", (await upload(sid, 1, parts[1])).ok);

// a turn with recAt, and a mark for the reply
const turn = await j(`/api/sessions/${sid}/turn`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ text: "Bonjour, je voudrais un café.", turnId: "t1", recAt: { studentStartMs: 4200, studentEndMs: 7600, partnerStartMs: 300, junk: 1 } }) });
check("turn with recAt accepted", turn.status === 200, String(turn.status));
check("mark accepted", (await j(`/api/sessions/${sid}/recording/mark`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ai: 1, recStartMs: 8100 }) })).status === 200);
check("invalid mark rejected", (await j(`/api/sessions/${sid}/recording/mark`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ai: 1, recStartMs: -5 }) })).status === 400);
check("meta accepted", (await j(`/api/sessions/${sid}/recording/meta`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ mime: "audio/webm;codecs=opus", partnerAudio: "mixed", durationMs: 12345 }) })).status === 200);

const sess = await teacher(`/api/teacher/sessions/${sid}`);
const rec = sess.data.recording;
check("session GET includes recording", rec && rec.chunks === 3 && rec.bytes === 1000 + 2100 + 1500 && rec.partnerAudio === "mixed" && rec.durationMs === 12345,
  JSON.stringify(rec));
const tr = sess.data.session.transcript;
const st = tr.find((x) => x.role === "student");
const ais = tr.filter((x) => x.role === "ai");
check("recAt stored on the transcript", st?.recStart === 4200 && st?.recEnd === 7600 && ais[0]?.recStart === 300, JSON.stringify({ st: [st?.recStart, st?.recEnd], ai0: ais[0]?.recStart }));
check("mark merged into the AI reply", ais[1]?.recStart === 8100, String(ais[1]?.recStart));

const dl = await fetch(`${BASE}/api/teacher/sessions/${sid}/recording?download=1`, { headers: T });
const buf = new Uint8Array(await dl.arrayBuffer());
const expect = new Uint8Array([...parts[0], ...parts[1], ...parts[2]]);
check("download is the concatenation in seq order", dl.ok && buf.length === expect.length && buf.every((b, i) => b === expect[i]), `${buf.length} bytes`);
check("download content-type", dl.headers.get("content-type") === "audio/webm", dl.headers.get("content-type"));
const date = new Date().toISOString().slice(0, 10);
check("download filename", dl.headers.get("content-disposition") === `attachment; filename="${code}-elodie-test-${date}.webm"`, dl.headers.get("content-disposition"));
const inline = await fetch(`${BASE}/api/teacher/sessions/${sid}/recording`, { headers: T });
check("inline GET has no attachment header", inline.ok && !inline.headers.get("content-disposition"));
await inline.arrayBuffer();
check("teacher recording requires the password", (await fetch(`${BASE}/api/teacher/sessions/${sid}/recording`)).status === 401);

// caps and validation
check("seq out of range → 400", (await upload(sid, 10000, fill(10, 1))).status === 400);
check("bad seq → 400", (await upload(sid, "x", fill(10, 1))).status === 400);
check("non-audio type → 415", (await upload(sid, 5, fill(10, 1), "text/plain")).status === 415);
check("empty chunk → 400", (await upload(sid, 5, new Uint8Array(0))).status === 400);
check(`chunk over ${chunkCap} bytes → 413`, (await upload(sid, 5, fill(chunkCap + 1, 1))).status === 413);
check("audio/mp4 accepted", (await upload(sid, 3, fill(10, 4), "audio/mp4")).ok);

// total cap (40 MB): fill a second session
{
  const sid2 = await newSession(code, "Cap Test");
  const big = fill(chunkCap, 7);
  const n = Math.floor(40_000_000 / chunkCap);
  let allOk = true;
  for (let i = 0; i < n; i++) allOk = allOk && (await upload(sid2, i, big)).ok;
  const over = await upload(sid2, n, big);
  const d = await over.json().catch(() => ({}));
  check("total cap of 40 MB per session", allOk && over.status === 413 && d.code === "recording_full", `${n} chunks ok, then ${over.status} ${d.code}`);
  check("replacing a chunk under the cap still works", (await upload(sid2, 0, fill(1000, 1))).ok);
  await teacher(`/api/teacher/sessions/${sid2}`, "DELETE");
}

// too late: move the start back past time limit + 15 min
{
  const sid3 = await newSession(code, "Late");
  check("upload in time", (await upload(sid3, 0, fill(100, 1))).ok);
  sql(`UPDATE sessions SET started_at = '${new Date(Date.now() - 21 * 60000).toISOString()}' WHERE id = '${sid3}'`);
  check("upload after time limit + 15 min → 409", (await upload(sid3, 1, fill(100, 1))).status === 409);
  await teacher(`/api/teacher/sessions/${sid3}`, "DELETE");
}

// recordConversation off → 403
{
  const off = await newActivity({ recordConversation: false });
  const s4 = await newSession(off, "Off");
  check("recordConversation off → 403", (await upload(s4, 0, fill(100, 1))).status === 403);
  check("meta when off → 403", (await j(`/api/sessions/${s4}/recording/meta`, { method: "POST", body: "{}" })).status === 403);
  const t4 = await teacher(`/api/teacher/sessions/${s4}`);
  check("no recording → null", t4.data.recording === null);
  await teacher(`/api/teacher/activities/${off}`, "DELETE");
}

// deletion: session delete and activity delete remove chunks (D1 rows and R2 objects)
const r2Exists = (key) => {
  try { execSync(`npx wrangler r2 object get oral-fle-recordings/${key} --local --pipe`, { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] }); return true; } catch { return false; }
};
if (backend === "r2") check("R2 object exists before deletion", r2Exists(`rec/${sid}/00001`));
await teacher(`/api/teacher/sessions/${sid}`, "DELETE");
check("session delete removes chunk rows and meta", sql(`SELECT (SELECT COUNT(*) FROM recording_chunks WHERE session_id='${sid}') + (SELECT COUNT(*) FROM recording_meta WHERE session_id='${sid}') AS n`)[0].n === 0);
if (backend === "r2") check("session delete removes R2 objects", !r2Exists(`rec/${sid}/00001`));
const sid5 = await newSession(code, "Activity delete");
await upload(sid5, 0, fill(100, 1));
await teacher(`/api/teacher/activities/${code}`, "DELETE");
check("activity delete removes recordings", sql(`SELECT COUNT(*) AS n FROM recording_chunks WHERE session_id='${sid5}'`)[0].n === 0);
if (backend === "r2") check("activity delete removes R2 objects", !r2Exists(`rec/${sid5}/00000`));

// cleanup button (recordings only)
{
  const c6 = await newActivity();
  const s6 = await newSession(c6, "Old");
  await upload(s6, 0, fill(100, 1));
  sql(`UPDATE sessions SET started_at = '${new Date(Date.now() - 3 * 86400_000).toISOString()}' WHERE id = '${s6}'`);
  const cl = await teacher("/api/teacher/cleanup", "POST", { days: 2, audioOnly: true });
  check("cleanup deletes old recordings", cl.data.recordingsDeleted >= 1 && sql(`SELECT COUNT(*) AS n FROM recording_chunks WHERE session_id='${s6}'`)[0].n === 0, JSON.stringify(cl.data));
  check("cleanup (recordings only) keeps the conversation", (await teacher(`/api/teacher/sessions/${s6}`)).status === 200);
  await teacher(`/api/teacher/activities/${c6}`, "DELETE");
}

// ---------------------------------------------------------------- recorder.js in Chromium
if (!process.env.SKIP_BROWSER) {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  const c7 = await newActivity();
  const s7 = await newSession(c7, "Browser");
  // A blank page on the app's origin (not shipped): the test imports the real modules.
  await page.route(`${BASE}/__rectest`, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>rec</title>" }));
  await page.goto(`${BASE}/__rectest`);
  const out = await page.evaluate(async (sessionId) => {
    const { ConversationRecorder } = await import("/recorder.js");
    const { voiceAudioContext, setRecordingTap } = await import("/voice.js");
    const errors = [];
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ctx = voiceAudioContext();
    const rec = new ConversationRecorder({ sessionId, onError: (e) => errors.push(e.message), timesliceMs: 1000, audioContext: ctx });
    await rec.start(mic);
    setRecordingTap((n) => rec.addPartnerSource(n));
    // partner: an oscillator in the voice context (as voice.js's tap would give), and one in a foreign context (bridged)
    const osc = ctx.createOscillator(); osc.frequency.value = 440;
    const g = ctx.createGain(); g.gain.value = 0.2; osc.connect(g); osc.start();
    rec.addPartnerSource(g);
    const other = new AudioContext();
    const osc2 = other.createOscillator(); osc2.frequency.value = 660; osc2.start();
    const bridged = rec.addPartnerSource(osc2);
    await new Promise((r) => setTimeout(r, 1200));
    rec.markAiLine(0);
    await new Promise((r) => setTimeout(r, 1800));
    await rec.stop();
    osc.stop(); osc2.stop(); other.close();
    return { errors, uploaded: rec.uploaded, mime: rec.mimeType, partner: rec.partnerAudio, bridged, duration: rec.elapsedMs() };
  }, s7);
  check("recorder uploads timeslice chunks", out.uploaded >= 3 && !out.errors.length, JSON.stringify(out));
  check("partner audio marked mixed", out.partner === "mixed" && out.bridged);
  const info = await teacher(`/api/teacher/sessions/${s7}`);
  check("meta stored by stop()", info.data.recording?.finalized && info.data.recording.partnerAudio === "mixed" && info.data.recording.durationMs > 2500,
    JSON.stringify(info.data.recording));
  check("markAiLine stored", typeof info.data.session.transcript.find((x) => x.role === "ai")?.recStart === "number");
  const decoded = await page.evaluate(async ({ sid, pw }) => {
    const res = await fetch(`/api/teacher/sessions/${sid}/recording`, { headers: { authorization: `Bearer ${pw}` } });
    const buf = await res.arrayBuffer();
    const n = buf.byteLength;
    const ab = await new AudioContext().decodeAudioData(buf);
    // loudness at 440/660 Hz is hard to check simply; check there is signal
    const d = ab.getChannelData(0);
    let peak = 0; for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    return { bytes: n, duration: ab.duration, peak };
  }, { sid: s7, pw: PW });
  check("downloaded file decodes, ~3 s long, with sound", decoded.duration > 2.3 && decoded.duration < 4.5 && decoded.peak > 0.05, JSON.stringify(decoded));
  await teacher(`/api/teacher/activities/${c7}`, "DELETE");
  await browser.close();
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll recording checks passed");
process.exit(failed ? 1 : 0);
