// Password hashing (scrypt) and bearer-token session middleware.
const crypto = require('crypto');
const { db } = require('./db');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

function verifyPassword(password, hash, salt) {
  const a = Buffer.from(hashPassword(password, salt).hash, 'hex');
  return crypto.timingSafeEqual(a, Buffer.from(hash, 'hex'));
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 30 * 864e5).toISOString();
  db.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)').run(token, userId, expires);
  return token;
}

// Attaches req.user if a valid token is present.
function loadUser(req, _res, next) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (m) {
    const row = db.prepare(`SELECT u.id, u.name, u.email, u.role, s.expires_at FROM sessions s
                            JOIN users u ON u.id = s.user_id WHERE s.token = ?`).get(m[1]);
    if (row && row.expires_at > new Date().toISOString()) req.user = { ...row };
    req.token = m[1];
  }
  next();
}

const requireAuth = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: 'Please log in.' });

const requireRole = role => (req, res, next) =>
  !req.user ? res.status(401).json({ error: 'Please log in.' })
    : req.user.role !== role ? res.status(403).json({ error: `Only ${role}s can do this.` })
      : next();

module.exports = { hashPassword, verifyPassword, createSession, loadUser, requireAuth, requireRole };
