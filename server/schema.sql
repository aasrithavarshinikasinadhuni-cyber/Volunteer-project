-- SDG Volunteer Platform schema (SQLite dialect of SQL)

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  salt          TEXT    NOT NULL,
  role          TEXT    NOT NULL CHECK (role IN ('volunteer','organizer')),
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT    NOT NULL
);

-- Reference data -------------------------------------------------------
CREATE TABLE IF NOT EXISTS sdgs (
  id    INTEGER PRIMARY KEY,           -- 1..17
  name  TEXT NOT NULL,
  color TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL
);

-- Volunteer profile ----------------------------------------------------
CREATE TABLE IF NOT EXISTS volunteer_profiles (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  bio            TEXT    NOT NULL DEFAULT '',
  country        TEXT    NOT NULL DEFAULT '',
  remote_ok      INTEGER NOT NULL DEFAULT 1,
  hours_per_week INTEGER NOT NULL DEFAULT 2
);

CREATE TABLE IF NOT EXISTS volunteer_skills (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_id INTEGER NOT NULL REFERENCES skills(id),
  level    INTEGER NOT NULL DEFAULT 2 CHECK (level BETWEEN 1 AND 3), -- 1 beginner, 2 intermediate, 3 expert
  PRIMARY KEY (user_id, skill_id)
);

-- Weekly availability windows, UTC. day: 0=Sun..6=Sat, hours 0..24
CREATE TABLE IF NOT EXISTS availability (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day        INTEGER NOT NULL CHECK (day BETWEEN 0 AND 6),
  start_hour INTEGER NOT NULL CHECK (start_hour BETWEEN 0 AND 23),
  end_hour   INTEGER NOT NULL CHECK (end_hour BETWEEN 1 AND 24),
  CHECK (end_hour > start_hour)
);

-- Projects -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS projects (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  organizer_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title             TEXT    NOT NULL,
  organization      TEXT    NOT NULL DEFAULT '',
  description       TEXT    NOT NULL,
  sdg_id            INTEGER NOT NULL REFERENCES sdgs(id),
  country           TEXT    NOT NULL DEFAULT '',
  remote            INTEGER NOT NULL DEFAULT 1,
  hours_per_week    INTEGER NOT NULL DEFAULT 4,   -- hours/week the project needs per volunteer
  status            TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS project_skills (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  skill_id   INTEGER NOT NULL REFERENCES skills(id),
  importance INTEGER NOT NULL DEFAULT 2 CHECK (importance IN (1,2)), -- 1 nice-to-have, 2 required
  PRIMARY KEY (project_id, skill_id)
);

CREATE TABLE IF NOT EXISTS project_slots (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  day        INTEGER NOT NULL CHECK (day BETWEEN 0 AND 6),
  start_hour INTEGER NOT NULL CHECK (start_hour BETWEEN 0 AND 23),
  end_hour   INTEGER NOT NULL CHECK (end_hour BETWEEN 1 AND 24),
  CHECK (end_hour > start_hour)
);

-- Applications ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS applications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message     TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
  match_score INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  last_reminded_at TEXT,
  UNIQUE (project_id, user_id)
);

-- Task tracking --------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title        TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  assignee_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status       TEXT    NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done')),
  est_hours    REAL    NOT NULL DEFAULT 1,
  logged_hours REAL    NOT NULL DEFAULT 0,
  verified     INTEGER NOT NULL DEFAULT 0,   -- organizer approved the work; only verified hours count
  github_url   TEXT    NOT NULL DEFAULT '', -- optional link to the volunteer's work
  file_name    TEXT    NOT NULL DEFAULT '', -- optional uploaded file (original name)
  file_key     TEXT    NOT NULL DEFAULT '', -- stored name under data/uploads
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);

-- Contribution certificates -------------------------------------------
CREATE TABLE IF NOT EXISTS certificates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT    NOT NULL UNIQUE,         -- public verification code
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  hours      REAL    NOT NULL,
  tasks_done INTEGER NOT NULL,
  issued_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, project_id)
);

CREATE INDEX IF NOT EXISTS idx_projects_sdg   ON projects(sdg_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project  ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);
CREATE INDEX IF NOT EXISTS idx_apps_project   ON applications(project_id);
CREATE INDEX IF NOT EXISTS idx_apps_user      ON applications(user_id);

-- In-app notifications -------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message    TEXT    NOT NULL,
  link       TEXT    NOT NULL DEFAULT '',
  is_read    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read);
