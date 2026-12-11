# Oral FLE: spoken French practice with an AI conversation partner

Students talk **out loud** in French with an on-screen character, in the browser, with nothing to install. The character can be:

- a café waiter
- a neighbour on the landing
- a grandmother at Sunday lunch
- a pharmacist
- a recruiter
- an oral examiner
- a debater who **argues back**

Its lips move as it speaks, and its face reacts. At the end, the AI writes a report on **your rubric** and on **the structures you asked students to practise**. You review the report, listen to the recordings and decide the final mark.

The whole interface, for students and for the teacher, is in English. The conversations are in French.

## What you can set for each activity

**The character**

- Name, gender, age, role or profession, and relationship to the student (stranger, customer, colleague, family member…)
- Seniority (junior, experienced, senior) and personality traits (warm, impatient, chatty, formal, sceptical, humorous…)
- Register (tu or vous, formal or familiar) and variety of French (France, Québec, Belgium, Switzerland, West Africa)
- Appearance (hair, skin tone, glasses, outfit) and voice, with a live preview

**The scene**

- 16 backdrops, including:
  - café, bakery, market, grocery, pharmacy and doctor's office
  - train station, hotel reception and street
  - apartment landing, kitchen and living room
  - office, exam room, debate stage and video call
- Props the character refers to, such as a menu with prices or a train timetable

**The focus**

- Grammar structures to practise, such as passé composé vs imparfait, the subjunctive after opinions, object pronouns, or the conditional for politeness. The list is filtered by level.
- Communicative functions, such as ordering, complaining, apologising, giving advice, disagreeing politely or negotiating.
- The character creates natural occasions to use them. The report counts each attempt and says whether it was correct.

**The exchange**

- CEFR level, scenario and roles
- Minimum and maximum turns, time limit and speech rate
- Turn-taking: **hands-free** (default: the microphone turns on by itself when the character stops speaking, and the answer is sent when the student pauses; the pause length is set per level and adjustable) or tap-to-talk
- Corrections: none, implicit recasts, or explicit
- Whether the character's lines are shown as subtitles: always, on request, or never
- English help button, typing fallback, audio recording of each answer, **recording of the whole conversation**, and one attempt per student

**The marking**

- Your rubric: criteria, descriptors and points
- What students see at the end

Fifteen ready-made activities (A1 to C1) are included. Duplicate one and adapt it, or start from scratch.

## Compared with ELBO's NOVA

| | NOVA (ELBO, pilot) | This tool |
|---|---|---|
| Formats | Debate and interview | Any role-play, interview, debate or oral exam: write your own scenario or start from 15 templates |
| On-screen partner | Animated avatar for debates; still image for interviews | Illustrated, lip-synced character with facial expressions in every format, plus an optional photoreal video avatar |
| Character | Fixed | Age, profession, seniority, personality, register, variety of French, appearance and voice |
| Setting | Not shown | 16 scenes with props (menus, timetables) for visual context and cultural cues |
| Targeted practice | No | Grammar structures and communicative functions, with a report per structure |
| Rubric | Fixed 5-criterion grid | Your own criteria and points |
| Cultural feedback | No | Notes on politeness and register (tu/vous, greetings, small talk) |
| Pronunciation | Automatic score | Not scored automatically: you listen to the recordings, and the AI flags answers the recogniser was unsure about |
| Data | Stored by ELBO (Canada) | Stored in your Cloudflare account and deleted automatically after 180 days |
| Price | Free during the pilot | You pay per use (see Cost) |

## How it works

| Part | What runs it |
|---|---|
| Student speech → text | The browser's speech recognition in French (Google in Chrome and Edge; Apple in Safari) |
| Character and grading | Claude (Anthropic API), called only from the server, so the key never reaches the browser |
| Character's voice | The browser's built-in voices (free), or ElevenLabs realistic voices (optional) |
| Character's face | An illustrated avatar drawn in the browser (free), or a HeyGen LiveAvatar photoreal video avatar (optional) |
| Server, database, hosting | One Cloudflare Worker with a D1 database (the free tier is enough for a class) |

### Browser support (tell students)

| Device | Works? |
|---|---|
| Chrome or Edge on Windows, Mac or Chromebook | ✅ Best |
| Safari on Mac, iPhone or iPad | ✅ Siri and Dictation must be turned on |
| Chrome on Android | ✅ Audio recording is off on phones |
| Firefox, Brave, Opera | ❌ No speech recognition. Students can type instead, but only if you allow typing. |

Headphones help: they stop the microphone from picking up the character's voice.

## Deploy (about 15 minutes, once)

You need:

1. **A Cloudflare account** (free): https://dash.cloudflare.com/sign-up
2. **An Anthropic API key.** Sign in at https://console.anthropic.com, then:
   - add credit under *Billing*
   - create a key under *API keys*
   - **set a monthly spend limit** under *Limits*
3. **Node.js 20 or newer** on your computer.

Then, in a terminal, in this folder:

```bash
npm install
npx wrangler login                       # opens the browser to authorise Cloudflare
npx wrangler d1 create oral-fle          # prints a database_id: paste it into wrangler.toml
npm run db:init:remote                   # creates the tables
npx wrangler r2 bucket create oral-fle-recordings   # storage for whole-conversation recordings (see below)
npx wrangler secret put ANTHROPIC_API_KEY    # paste your Anthropic key when asked
npx wrangler secret put TEACHER_PASSWORD     # choose a long teacher password
npm run deploy                           # prints your site address, e.g. https://oral-fle.<you>.workers.dev
```

Next:

1. Open `https://oral-fle.<you>.workers.dev/teacher.html` and log in.
2. Create an activity.
3. Click **Try it as a student ↗** and try it yourself first.
4. Give students the activity link or its 6-letter code.

**Check the real AI once (it costs a few cents):**

```bash
BASE=https://oral-fle.<you>.workers.dev TEACHER_PASSWORD=yourpassword npm run test:live
```

This plays two scripted conversations: an A1 café, and a B2 debate that includes an attempt to cheat the grader. For each reply it prints the text, the facial expression and the response time. It then prints the focus report and the proposed marks, and deletes its test activity.

### Whole-conversation recordings (R2 or D1)

Activities can record the **whole conversation** as one audio file (student and partner), which you can play, seek and download from the conversation's review page. Lines of the transcript show **▶ 2:31** links that jump to that moment. It is on for new activities and off for activities created before this feature; change it with **Record the whole conversation** in an activity's settings.

- **Where the audio goes.** With the `[[r2_buckets]]` block in `wrangler.toml` (binding `RECORDINGS`, bucket `oral-fle-recordings`), recordings are stored in Cloudflare R2. R2 must be enabled once in the Cloudflare dashboard (*R2 Object Storage*; the free tier is 10 GB, which is roughly 900 hours of recordings at 24 kbit/s), then create the bucket with the command above.
- **Without R2:** delete the `[[r2_buckets]]` block from `wrangler.toml`. Recordings are then stored in the D1 database instead (fine for a few classes: a free-plan D1 database holds 500 MB, about 45 hours of recordings). If you add R2 later, recordings already in D1 stay playable.
- **Size:** about 11 MB per hour of conversation; a recording is capped at 40 MB.
- **Which students are recorded:** computers (Chrome, Edge, Safari on macOS). Phones cannot record while speech recognition listens, so their conversations have a transcript but no recording (the student is told on the start screen).
- **Students are told.** The start screen says "The whole conversation is recorded so your teacher can listen to it.", and a red **● Recording** badge shows during the conversation.
- **Reloading the page:** a conversation has one recording. If the student reloads the page and resumes, recording does not restart (a second recording could not be joined to the first); you hear the conversation up to the reload, the review page says so, and the transcript covers the rest. Closing the tab can lose the last few seconds.
- **The partner's voice:** with realistic voices (ElevenLabs) and the photoreal avatar, the partner's audio is mixed into the file. With the browser's voice, it cannot be captured directly, so in practice the recording holds the student only: students are told to wear headphones, and the microphone's echo cancellation removes the speakers anyway. The transcript still shows the partner's lines in sync. Choose the ElevenLabs voice or the photoreal avatar if you need both voices in the file.

### Optional: realistic voices (ElevenLabs)

1. Create an account at https://elevenlabs.io and copy an API key (*Profile → API keys*).
2. Run `npx wrangler secret put ELEVENLABS_API_KEY`, then `npm run deploy`.
3. In each activity, under *Avatar & voice*, choose **Realistic voice** and pick a voice. The ▶ button plays a preview.

Cost:

- Each character spoken costs about 1 credit, and a 10-minute conversation uses about 1,500–3,000 characters.
- The Creator plan (US$22/month, 100,000 characters) therefore covers about 40–60 conversations.
- `MAX_TTS_CHARS_PER_DAY` in `wrangler.toml` caps daily use.
- If the key is missing or the quota runs out, the browser voice is used instead.

### Optional: photoreal video avatar (HeyGen LiveAvatar)

1. Create an account at https://app.liveavatar.com and copy an API key. This is separate from a regular HeyGen account.
2. Run `npx wrangler secret put LIVEAVATAR_API_KEY`, then `npm run deploy`.
3. In each activity, choose **Photoreal video avatar**, then pick an avatar and a French voice.

Cost:

- About 2 credits per minute, which is roughly US$0.18 per minute (about $1.80 per 10-minute conversation) on the Essential plan.
- To test for free, set `LIVEAVATAR_SANDBOX = "1"`. You get one test avatar and sessions of about 1 minute.
- `MAX_AVATAR_SESSIONS_PER_DAY` caps daily use.
- If the avatar can't start, the illustrated avatar is used.

## Cost

You pay Anthropic per use. With the default model (`claude-opus-5-5`), a 10-minute conversation plus its report costs roughly **US$0.10–0.30**.

For shorter pauses between turns and a lower cost, change `CHAT_MODEL` in `wrangler.toml`, then run `npm run deploy`:

- `claude-sonnet-5-5`: about half the cost, and faster
- `claude-haiku-5-5`: about 1 cent, and fastest; still good for A1–B1

You can keep `EVAL_MODEL` on Opus for the report.

Built-in guards (in `wrangler.toml`):

- daily caps for the whole site, for each activity and for each network address
- at most 40 student turns per conversation
- closing an activity in the dashboard stops new conversations immediately

Also set a spend limit in the Anthropic Console.

## Rehearse without the AI (free)

Set `MOCK_AI = "1"` in `wrangler.toml`, or run `npm run dev:mock` locally. Replies are canned, so you can check microphones and browsers in your classroom before you spend anything.

## Run and test locally

```bash
npm install
printf 'TEACHER_PASSWORD=prof-test\nMOCK_AI=1\n' > .dev.vars
npm run db:init
npm run dev                         # http://localhost:8787 and /teacher.html
npm test                            # Playwright end-to-end test (needs `playwright` installed): hands-free turns,
                                    #   whole-conversation recording (fake mic) and the teacher's player, phones, tap mode
node test/recording.mjs             # whole-conversation recording: API, storage, deletion, and the browser recorder
```

`/avatar-gallery.html` shows every illustrated character, scene and expression.

## Security and privacy

- **Protect the teacher pages.** The teacher password is rate-limited, but it is safer to put Cloudflare Access (free for up to 50 users) in front of `/teacher.html` and `/api/teacher/*`:
  1. In the Cloudflare dashboard, go to *Zero Trust → Access → Applications → Add → Self-hosted*.
  2. Enter those two paths.
  3. Allow only your email address.
- **The student's voice** is turned into text by the browser's speech service: Google for Chrome, Edge and Android; Apple for Safari.
- **The text of the conversation** is sent to Anthropic to generate replies and the report. It includes the student's name, their student number if you ask for it, and what was said.
- **The character's lines** also go to ElevenLabs (voice) and HeyGen LiveAvatar (video) if you use them.
- **Storage:** conversations are stored in your Cloudflare D1 database, with audio clips if recording is on.
  - Whole-conversation recordings are stored in your R2 bucket (or in D1 without one). Students are told on the brief screen that the conversation is recorded; uploads are accepted only during the conversation (its time limit plus 15 minutes), and only you can listen to or download them, with the teacher password.
  - They are deleted automatically after `RETENTION_DAYS` (180 by default), recordings included.
  - You can also delete a conversation, an activity or old data from *Usage & data* in the dashboard (*Delete recordings only* also removes whole-conversation recordings). Deleting a conversation or an activity deletes its recordings.
- Check NUS rules on using external AI services with student data before collecting student numbers.

## Good to know (limits)

- **Pronunciation:** the AI sees only a transcript, so it cannot hear pronunciation, and speech recognition tends to "correct" what students say. Turn on **audio recording** and listen with the ▶ button for anything that affects the mark.
- **The AI's mark is only a proposal.** The score boxes start empty, with the AI's score shown in grey. Type your own scores, or click *Copy the AI's scores*. The CSV keeps both side by side.
- **Speech recognition needs an Internet connection** and a reasonably quiet room.
- **Tested only with canned replies so far.** Run `npm run test:live` once after deploying, and try each new activity yourself before giving it to students. The ElevenLabs and LiveAvatar connections were built from their documentation and have not yet been tried with real keys.

## Where to change things

- Templates, scenes, and the grammar and function lists: `src/presets.js`
- What the AI is told: `src/prompts.js`
- Illustrated avatar and scenes: `public/avatar.js`, `public/scenes.js`
- Models, effort, caps and retention: `wrangler.toml`
- Design notes: `docs/ARCHITECTURE-v2.md`
