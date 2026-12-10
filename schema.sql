-- Oral FLE — D1 schema. Safe to run more than once.
CREATE TABLE IF NOT EXISTS activities (
  code        TEXT PRIMARY KEY,          -- short code students type / link ?a=CODE
  data        TEXT NOT NULL,             -- JSON activity definition
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id              TEXT PRIMARY KEY,
  activity_code   TEXT NOT NULL,
  student_name    TEXT NOT NULL,
  student_id      TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'active',   -- active | finished | evaluated | error
  transcript      TEXT NOT NULL DEFAULT '[]',       -- JSON [{role, text, t, confidence?}]
  turns           INTEGER NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS audio_clips (
  session_id  TEXT NOT NULL,
  turn        INTEGER NOT NULL,
  mime        TEXT NOT NULL,
  data        BLOB NOT NULL,
  PRIMARY KEY (session_id, turn)
);

CREATE TABLE IF NOT EXISTS usage_daily (
  day        TEXT PRIMARY KEY,
  sessions   INTEGER NOT NULL DEFAULT 0,
  ai_calls   INTEGER NOT NULL DEFAULT 0
);
