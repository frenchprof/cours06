# Oral FLE v2: architecture contract

v2 adds personas, illustrated scenes and avatars, optional photoreal avatars, optional realistic voices, a focus on grammar and communication, and an English interface. Each module below has one owner and a fixed interface. Do not change another module's files.

The UI language is **English**. Conversation content, meaning what the AI partner says, stays **French**.

## Data model (activity JSON, sanitised by `sanitizeActivity` in src/worker.js)

```js
activity = {
  title, level: "A1"|"A2"|"B1"|"B2"|"C1", format: "guided"|"roleplay"|"interview"|"exam"|"debate"|"free",
  scene: "<scene id from public/scenes.js SCENES>",          // visual setting
  props: { title: "Menu", items: [{ label: "Café", value: "2,50 €" }] } | null, // context board shown in the scene
  persona: {
    name: "Martine", gender: "female"|"male", age: 58,
    role: "boulangère",              // profession/role in French
    relationship: "shopkeeper"|"neighbour"|"family"|"friend"|"colleague"|"official"|"examiner"|"health"|"service"|"stranger"|"interviewer"|"debater",
    seniority: "student"|"junior"|"experienced"|"senior"|"retired",
    traits: ["warm","chatty"],       // from TRAITS in src/presets.js
    register: "tu"|"vous"|"auto",
    variety: "france"|"quebec"|"belgique"|"suisse"|"senegal"|"maroc"|"cote_ivoire",
    appearance: { skin: 1..6, hair: "short"|"medium"|"long"|"curly"|"coily"|"bun"|"braids"|"bald"|"headscarf", hairColor: "black"|"brown"|"auburn"|"blonde"|"grey"|"white", facialHair: "none"|"stubble"|"moustache"|"beard", glasses: boolean, outfit: "auto"|"apron"|"suit"|"casual"|"smart"|"medical"|"uniform"|"cardigan" },
    voice: { elevenVoiceId: "" },    // optional ElevenLabs voice
    liveAvatarId: "", liveAvatarVoiceId: "", // optional LiveAvatar ids
  },
  focus: { grammar: ["passe_compose", ...], functions: ["commander", ...], vocabulary: "free text", intensity: "light"|"strong" },
  avatarMode: "illustrated"|"photoreal"|"none",
  voiceEngine: "browser"|"elevenlabs",   // photoreal avatars use their own voice
  feedbackLanguage: "en"|"fr",
  ...the v1 fields (aiRole, studentRole, scenario, studentInstructions, studentInstructionsEn, goals, openingLine, aiBehavior,
     correction, speechRate, minTurns, maxTurns, timeLimitMin, showAiText, allowTyping, allowEnglishHelp, recordAudio,
     feedbackToStudent, pronunciation, rubric)
}
```

## Module A: illustrated avatar and scenes (public/avatar.js, public/scenes.js, public/avatar-gallery.html)

```js
// public/avatar.js
export function createAvatar(container: HTMLElement, persona): AvatarController
AvatarController = {
  setState(s: "idle"|"listening"|"thinking"|"speaking"): void,
  setMouth(open: number /* 0..1 */): void,     // called up to 60×/s by lip-sync drivers
  setExpression(e: "neutral"|"smile"|"surprised"|"skeptical"|"concerned"): void,
  update(persona): void,                       // re-render after the teacher edits appearance
  destroy(): void,
}
export function describePersona(persona): string // English alt text, e.g. "Illustrated woman in her fifties, baker's apron"

// public/scenes.js
export const SCENES: { [id]: { label: string /* English */, labelFr: string, defaultProps?: {title, items} } }
export function renderScene(container: HTMLElement, sceneId, props): { update(sceneId, props): void, destroy(): void }
```

## Module B: photoreal avatar, HeyGen LiveAvatar (src/liveavatar.js, public/liveavatar.js)

Server (src/liveavatar.js) exports handlers that the router wires up:

```js
export async function liveAvatarStart(env, { session, activity }) -> object   // returns { livekit_url, livekit_client_token, session_id, max_session_duration }
export async function liveAvatarStop(env, { liveSessionId }) -> void
export async function liveAvatarList(env) -> { avatars: [...], voices: [...] }   // for the teacher's picker, French voices first
```

These use `env.LIVEAVATAR_API_KEY` (header `X-API-KEY`) and `https://api.liveavatar.com`, in FULL mode. Set `is_sandbox` from `env.LIVEAVATAR_SANDBOX === "1"`. The language is French. When no key is configured, throw `HttpError`-like `{ status: 503 }`.

Client (public/liveavatar.js):

```js
export async function connectLiveAvatar(container: HTMLElement, startInfo, { onState }) -> {
  speak(text): Promise<void>,   // sends avatar.speak_text and resolves on avatar.speak_ended (with timeout)
  interrupt(): void,
  disconnect(): Promise<void>,
}
```

It throws when it can't connect, so the caller can fall back to the illustrated avatar.

## Module C: voices and lip-sync (src/tts.js, public/voice.js)

Server (src/tts.js):

```js
export async function synthesize(env, { text, persona, rate }) -> Response (audio/mpeg)  // ElevenLabs; env.ELEVENLABS_API_KEY
export async function listVoices(env) -> { voices: [{ voice_id, name, gender, age, accent, preview_url, labels }] }
export function defaultVoiceFor(persona) -> voice_id   // sensible default per gender/age when none is chosen
```

Client (public/voice.js):

```js
export class VoiceOut {
  constructor({ engine: "browser"|"elevenlabs"|"photoreal", sessionId, avatar /* AvatarController|null */, live /* connectLiveAvatar() result|null */, persona })
  async init(): void
  speak(text, rate): Promise<void>   // resolves when finished or stopped; never rejects (falls back to browser TTS on error)
  stop(): void
  get speaking(): boolean
}
```

This also contains the lip-sync drivers:
- ElevenLabs audio: WebAudio AnalyserNode RMS → `avatar.setMouth`.
- Browser TTS: a synthetic syllable-rhythm mouth animation for the utterance's expected duration, cut on end or stop.
- It sets the avatar state to speaking or idle.

It uses `Speaker` from public/speech.js for browser TTS, picking a voice that matches the persona's gender.

## Module D+E (integrator): personas, focus, prompts, English UI, routing

Files: src/presets.js, src/prompts.js, src/worker.js, public/index.html, public/student.js, public/teacher.html, public/teacher.js, public/style.css, tests.
