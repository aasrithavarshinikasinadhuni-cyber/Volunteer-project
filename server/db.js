// Database setup using Node's built-in SQLite driver (no native build needed).
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'volunteer.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

// Lightweight migration for databases created before email notifications existed.
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'email_notify')) {
  db.exec('ALTER TABLE users ADD COLUMN email_notify INTEGER NOT NULL DEFAULT 1');
}

if (!db.prepare('PRAGMA table_info(applications)').all().some(c => c.name === 'last_reminded_at')) {
  db.exec('ALTER TABLE applications ADD COLUMN last_reminded_at TEXT');
}

{
  const cols = db.prepare('PRAGMA table_info(tasks)').all().map(c => c.name);
  for (const c of ['github_url', 'file_name', 'file_key']) {
    if (!cols.includes(c)) db.exec(`ALTER TABLE tasks ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
  }
}

// Run fn inside a transaction; roll back on error.
function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { db, tx, DB_PATH };
