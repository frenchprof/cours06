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
