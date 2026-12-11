-- Speaking practice app: D1 schema. Safe to run more than once on a new database.
CREATE TABLE IF NOT EXISTS activities (
  code          TEXT PRIMARY KEY,          -- short code students type, or link ?a=CODE
  data          TEXT NOT NULL,             -- JSON activity definition
  active        INTEGER NOT NULL DEFAULT 1,
  opening_cache TEXT,                      -- AI-generated first line, reused for every student
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id              TEXT PRIMARY KEY,
  activity_code   TEXT NOT NULL,
  student_name    TEXT NOT NULL,
  student_id      TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'active',   -- active | finished | evaluating | evaluated
  transcript      TEXT NOT NULL DEFAULT '[]',       -- JSON [{role: ai|student|help|event, text, t, ...}]
  turns           INTEGER NOT NULL DEFAULT 0,
  busy_until      INTEGER,                           -- ms timestamp: a turn is being processed
  ai_calls        INTEGER NOT NULL DEFAULT 0,        -- AI requests made by this session
  eval_attempts   INTEGER NOT NULL DEFAULT 0,
  avatar_starts   INTEGER NOT NULL DEFAULT 0,
  live_id         TEXT,                              -- running photoreal avatar session, if any
  ai_evaluation   TEXT,                              -- JSON proposed by the AI
  teacher_scores  TEXT,                              -- JSON {criterionId: points}
  teacher_comment TEXT,
  final_grade     REAL,
  graded_at       TEXT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT,
  client_info     TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_activity ON sessions(activity_code, started_at);
CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);

CREATE TABLE IF NOT EXISTS audio_clips (
  session_id  TEXT NOT NULL,
  turn        INTEGER NOT NULL,
  mime        TEXT NOT NULL,
  data        BLOB NOT NULL,
  created_at  TEXT,
  PRIMARY KEY (session_id, turn)
);

CREATE TABLE IF NOT EXISTS usage_daily (
  day             TEXT PRIMARY KEY,
  sessions        INTEGER NOT NULL DEFAULT 0,
  ai_calls        INTEGER NOT NULL DEFAULT 0,
  tts_chars       INTEGER NOT NULL DEFAULT 0,
  avatar_sessions INTEGER NOT NULL DEFAULT 0
);

-- Rate limits (per network, per activity, failed teacher logins).
CREATE TABLE IF NOT EXISTS counters (
  key     TEXT PRIMARY KEY,
  n       INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL
);

-- Whole-conversation recording (one MediaRecorder run per session, uploaded in timeslice chunks).
-- Index of chunks; `data` holds the bytes when no R2 bucket is bound (D1 fallback), NULL when the
-- bytes are in R2 under rec/<session_id>/<seq zero-padded to 5>.
CREATE TABLE IF NOT EXISTS recording_chunks (
  session_id  TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  mime        TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  data        BLOB,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE IF NOT EXISTS recording_meta (
  session_id    TEXT PRIMARY KEY,
  mime          TEXT NOT NULL DEFAULT '',
  partner_audio TEXT NOT NULL DEFAULT 'mic-only',  -- mixed | mic-only
  started_at    INTEGER NOT NULL,                  -- ms timestamp of the first chunk
  duration_ms   INTEGER,                           -- sent by the client when it stops
  finalized     INTEGER NOT NULL DEFAULT 0,
  marks         TEXT NOT NULL DEFAULT '{}',        -- JSON {aiLineIndex: recStartMs}
  run_id        TEXT NOT NULL DEFAULT '',          -- the one recorder run accepted for this session
  resumed       INTEGER NOT NULL DEFAULT 0         -- 1 if the student reloaded and resumed (rest not recorded)
);
