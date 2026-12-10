# Oral FLE: spoken French practice with an AI partner

Students talk **out loud** in French with an AI partner, in the browser, with nothing to install. The AI can play a café waiter, a recruiter, an oral examiner, or a debater who **takes the opposite side** and contests their arguments. At the end, the AI proposes a mark on **your rubric**. You review it, listen to the recordings, and decide the final mark.

- **Students:** open a link (or type a 6-letter code), enter their name, check their mic, and talk.
- **Teacher (`/teacher.html`):** create activities from 7 ready-made templates (A1 to C1) or from scratch. For each activity you set:
  - CEFR level, format, scenario and roles
  - AI speech rate
  - corrections during the exchange (none, implicit recasts, or explicit)
  - whether the AI's lines are shown as text (always, on request, or never)
  - English help, typing fallback and audio recording
  - minimum and maximum turns, and the time limit
  - the rubric (criteria, descriptors and points)
  - what students see at the end
- **Review:** full transcript with speech-recognition confidence, a ▶ button per answer (if recording is on), and the AI's proposed score per criterion with quotes as evidence. You enter your own scores, final mark and comment, then export to CSV.

## How it works

| Part | What runs it |
|---|---|
| Student speech → text | The browser's speech recognition (Chrome/Edge: Google; Safari: Apple), French (fr-FR) |
| AI partner and grading | Claude (Anthropic API), called only from the server, so the key is never in the browser |
| AI voice | The browser's built-in French voices (speed set by the teacher) |
| Server, database, hosting | One Cloudflare Worker with a D1 database (free tier is enough for a class) |

### Browser support (tell students)

| Device | Works? |
|---|---|
| Chrome or Edge on Windows, Mac or Chromebook | ✅ Best |
| Safari on Mac, iPhone or iPad | ✅ (Siri and Dictation must be enabled) |
| Chrome on Android | ✅ |
| Firefox | ❌ No speech recognition. Students can type instead, but only if you allow typing |

Headphones help: they stop the AI voice from being picked up by the mic.

## Deploy (about 15 minutes, once)

You need:

1. **A Cloudflare account** (free): https://dash.cloudflare.com/sign-up
2. **An Anthropic API key:** sign in at https://console.anthropic.com, add credit under *Billing*, create a key under *API keys*, and **set a monthly spend limit** under *Limits*.
3. **Node.js 20 or newer** on your computer.

Then, in a terminal, in this folder:

```bash
npm install
npx wrangler login                       # opens the browser to authorise Cloudflare
npx wrangler d1 create oral-fle          # prints a database_id: paste it into wrangler.toml
npm run db:init:remote                   # creates the tables
npx wrangler secret put ANTHROPIC_API_KEY    # paste your Anthropic key when asked
npx wrangler secret put TEACHER_PASSWORD     # choose the teacher password
npm run deploy                           # prints your site address, e.g. https://oral-fle.<you>.workers.dev
```

Then open `https://oral-fle.<you>.workers.dev/teacher.html`, log in with your password, create an activity, and click **Essayer comme étudiant ↗** to try it yourself first.

**Check the real AI (recommended once, costs a few cents):**

```bash
BASE=https://oral-fle.<you>.workers.dev TEACHER_PASSWORD=yourpassword npm run test:live
```

This plays two short scripted conversations, an A1 café and a B2 debate (which includes an attempt to cheat the grader). It prints every AI reply, the response times and the proposed grades, then deletes its test activity.

## Cost

You pay Anthropic per use. With the default model (`claude-opus-5-5`), a 10-minute conversation plus its grading costs roughly **US$0.10–0.30**. To make it about **1 cent**, set `CHAT_MODEL = "claude-haiku-5-5"` in `wrangler.toml` and run `npm run deploy` again. Haiku is faster, and conversation quality is still good for A1–B1. You can keep `EVAL_MODEL` on Opus for grading.

Built-in guards (in `wrangler.toml`):

- `MAX_SESSIONS_PER_DAY` and `MAX_AI_CALLS_PER_DAY` cap the whole site
- each conversation is capped at 40 student turns and 30 help requests
- closing an activity in the dashboard stops new conversations immediately

Also set a spend limit in the Anthropic Console.

## Rehearse without the AI (free)

Set `MOCK_AI = "1"` in `wrangler.toml` (or run `npm run dev:mock` locally). Replies are canned, so you can check that microphones and browsers work in your classroom before you spend anything.

## Run and test locally

```bash
npm install
printf 'TEACHER_PASSWORD=prof-test\nMOCK_AI=1\n' > .dev.vars
npm run db:init
npm run dev                         # http://localhost:8787 and /teacher.html
npm test                            # Playwright end-to-end test (needs `playwright` installed)
```

`npm test` drives a real Chromium through a teacher and three kinds of student: desktop, iPhone-sized, and a browser with no speech recognition. It covers creating an activity, a full spoken conversation, feedback, grading, the audio clips, the CSV export, resuming after a page reload, and closed activities.

## Privacy: what to tell students

- **The student's voice** is turned into text by their browser's speech service (Google for Chrome, Edge and Android; Apple for Safari).
- **The text of the conversation** (name, student number if you ask for it, and what they said) is sent to Anthropic to generate replies and the grading proposal. It is stored in your Cloudflare D1 database. If you turn on recording, the audio clips are stored there too.
- **Deleting:** you can delete a conversation, or a whole activity with all its conversations, from the dashboard.
- Check your institution's rules on using external AI services with student data before collecting student numbers.

## Good to know (limits)

- **Pronunciation:** the AI only sees a transcript, so it cannot hear pronunciation. It flags answers the speech recogniser was unsure about. To judge pronunciation yourself, turn on **audio recording** and listen with the ▶ button.
- **The AI's mark is only a proposal.** The prompt tells it to ignore what speech recognition decides on its own (punctuation and homophones such as *parlé/parler*) and to quote evidence for each score. You still have the final say, and the CSV keeps the AI's and your scores side by side.
- **Speech recognition needs an Internet connection** and a reasonably quiet room.

## Where to change things

- Templates and rubrics: `src/presets.js`
- What the AI is told: `src/prompts.js` (conversation rules per level and format, correction modes, grading instructions)
- Models, effort and caps: `wrangler.toml`
