// "Sign in with Google / GitHub / Microsoft" using the standard OAuth 2.0 authorization-code flow.
// A provider is enabled only when its CLIENT_ID and CLIENT_SECRET are set in .env (see .env.example).
//
//   browser -> /api/auth/oauth/:provider/start -> provider login page
//   provider -> /api/auth/oauth/:provider/callback?code&state -> we create/find the user + session
//   browser -> /#/oauth?code=<one-time code> -> POST /api/auth/oauth/exchange -> session token
const crypto = require('crypto');
const path = require('path');
const express = require('express');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* no .env: fine */ }
const { db, tx } = require('./db');
const A = require('./auth');

const APP_URL = (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
const get = (url, headers) => fetch(url, { headers: { 'User-Agent': 'GoalMakers', ...headers }, signal: AbortSignal.timeout(10000) }).then(r => r.json());
const post = (url, form) => fetch(url, {
  method: 'POST', signal: AbortSignal.timeout(10000),
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
  body: new URLSearchParams(form),
}).then(r => r.json());

// Each provider: where to send the user, how to swap the code for a token, and how to read the profile.
// `verified` says whether the provider vouches for the email address (needed to link to an existing account).
const PROVIDERS = {
  google: {
    label: 'Google',
    auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile', extra: { prompt: 'select_account' },
    async profile(t) {
      const u = await get('https://openidconnect.googleapis.com/v1/userinfo', { Authorization: 'Bearer ' + t });
      return { email: u.email, name: u.name, verified: u.email_verified === true };
    },
  },
  github: {
    label: 'GitHub',
    auth: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email', extra: {},
    async profile(t) {
      const h = { Authorization: 'Bearer ' + t, Accept: 'application/vnd.github+json' };
      const [u, emails] = await Promise.all([get('https://api.github.com/user', h), get('https://api.github.com/user/emails', h)]);
      const e = Array.isArray(emails) ? emails.find(x => x.primary && x.verified) : null;
      return { email: e && e.email, name: u.name || u.login, verified: !!e };
    },
  },
  linkedin: {
    label: 'LinkedIn',
    auth: 'https://www.linkedin.com/oauth/v2/authorization', token: 'https://www.linkedin.com/oauth/v2/accessToken',
    scope: 'openid profile email', extra: {},            // "Sign In with LinkedIn using OpenID Connect"
    async profile(t) {
      const u = await get('https://api.linkedin.com/v2/userinfo', { Authorization: 'Bearer ' + t });
      return { email: u.email, name: u.name, verified: u.email_verified === true };
    },
  },
  microsoft: {
    label: 'Microsoft',
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'openid email profile', extra: {},
    async profile(t) {
      const u = await get('https://graph.microsoft.com/oidc/userinfo', { Authorization: 'Bearer ' + t });
      return { email: u.email, name: u.name, verified: false }; // Microsoft does not guarantee email ownership
    },
  },
};

const creds = id => ({ id: process.env[`${id.toUpperCase()}_CLIENT_ID`], secret: process.env[`${id.toUpperCase()}_CLIENT_SECRET`] });
const enabled = id => { const c = creds(id); return !!(c.id && c.secret); };
const redirectUri = id => `${APP_URL}/api/auth/oauth/${id}/callback`;

// Short-lived in-memory stores (fine for a single server process).
const states = new Map();   // state -> { provider, role, exp }
const codes = new Map();    // one-time code -> { token, user, isNew, exp }
const sweep = m => { const now = Date.now(); for (const [k, v] of m) if (v.exp < now) m.delete(k); };

const router = express.Router();

router.get('/providers', (_req, res) => {
  res.json(Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, enabled: enabled(id) })));
});

router.get('/:provider/start', (req, res) => {
  const id = req.params.provider, p = PROVIDERS[id];
  if (!p) return res.status(404).json({ error: 'Unknown provider.' });
  if (!enabled(id)) return res.redirect(`/#/login?oauth_error=${encodeURIComponent(p.label + ' sign-in is not configured yet.')}`);
  sweep(states);
  const state = crypto.randomBytes(16).toString('hex');
  states.set(state, { provider: id, role: req.query.role === 'organizer' ? 'organizer' : 'volunteer', exp: Date.now() + 10 * 60e3 });
  const q = new URLSearchParams({
    client_id: creds(id).id, redirect_uri: redirectUri(id), response_type: 'code', scope: p.scope, state, ...p.extra,
  });
  res.redirect(`${p.auth}?${q}`);
});

router.get('/:provider/callback', async (req, res) => {
  const id = req.params.provider, p = PROVIDERS[id];
  const fail = msg => res.redirect(`/#/login?oauth_error=${encodeURIComponent(msg)}`);
  if (!p || !enabled(id)) return fail('Sign-in provider is not available.');
  const st = states.get(String(req.query.state || ''));
  states.delete(String(req.query.state || ''));
  if (!st || st.provider !== id || st.exp < Date.now()) return fail('Sign-in expired. Please try again.');
  if (req.query.error || !req.query.code) return fail(`${p.label} sign-in was cancelled.`);
  try {
    const tok = await post(p.token, {
      grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri(id),
      client_id: creds(id).id, client_secret: creds(id).secret,
    });
    if (!tok.access_token) return fail(`${p.label} did not approve the sign-in.`);
    const prof = await p.profile(tok.access_token);
    const email = String(prof.email || '').trim().toLowerCase();
    if (!email) return fail(`${p.label} did not share a verified email address.`);

    let user = db.prepare('SELECT id, name, email, role FROM users WHERE email=?').get(email), isNew = false;
    if (user) {
      // Never log into an existing account on the strength of an email the provider doesn't vouch for.
      if (!prof.verified) return fail('This email already has an account. Log in with your password instead.');
    } else {
      const { hash, salt } = A.hashPassword(crypto.randomBytes(32).toString('hex')); // no usable password
      const name = String(prof.name || email.split('@')[0]).slice(0, 100);
      const uid = tx(() => {
        const n = Number(db.prepare('INSERT INTO users (name,email,password_hash,salt,role) VALUES (?,?,?,?,?)').run(name, email, hash, salt, st.role).lastInsertRowid);
        if (st.role === 'volunteer') db.prepare('INSERT INTO volunteer_profiles (user_id) VALUES (?)').run(n);
        return n;
      });
      user = { id: uid, name, email, role: st.role }; isNew = true;
    }
    sweep(codes);
    const code = crypto.randomBytes(24).toString('hex');
    codes.set(code, { token: A.createSession(user.id), user: { id: user.id, name: user.name, email: user.email, role: user.role }, isNew, exp: Date.now() + 60e3 });
    res.redirect(`/#/oauth?code=${code}`);
  } catch (e) {
    console.error('OAuth error:', e.message);
    fail('Could not complete sign-in. Please try again.');
  }
});

// The browser swaps the one-time code for the real session token (keeps the token out of URLs and history).
router.post('/exchange', (req, res) => {
  const c = codes.get(String(req.body.code || ''));
  codes.delete(String(req.body.code || ''));
  if (!c || c.exp < Date.now()) return res.status(400).json({ error: 'Sign-in link expired. Please try again.' });
  res.json({ token: c.token, user: c.user, isNew: c.isNew });
});

module.exports = { router, PROVIDERS };
