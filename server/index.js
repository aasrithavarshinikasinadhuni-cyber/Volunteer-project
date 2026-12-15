// SDG Volunteer Platform - REST API + static frontend
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { db, tx } = require('./db');
const { seedReference, seedDemo, seedCatalog } = require('./seed');
const A = require('./auth');
const { sendMail } = require('./mailer');
const M = require('./matching');

seedReference();
if (process.env.SEED_DEMO !== '0') { seedDemo(); seedCatalog(); }

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(A.loadUser);

// ---- helpers -----------------------------------------------------------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => new HttpError(400, msg);
const forbid = msg => new HttpError(403, msg || 'Not allowed.');
const notFound = what => new HttpError(404, `${what} not found.`);
const row = o => (o ? { ...o } : o);
const rows = a => a.map(row);
const int = (v, d = 0) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d);
const text = (v, max, name, required = false) => {
  const s = String(v ?? '').trim();
  if (required && !s) throw bad(`${name} is required.`);
  if (s.length > max) throw bad(`${name} must be at most ${max} characters.`);
  return s;
};
function cleanSlots(slots) {
  if (!Array.isArray(slots)) return [];
  return slots.slice(0, 50).map(s => {
    const day = int(s.day, -1), a = int(s.start_hour, -1), b = int(s.end_hour, -1);
    if (day < 0 || day > 6 || a < 0 || a > 23 || b < 1 || b > 24 || b <= a) throw bad('Invalid time slot.');
    return [day, a, b];
  });
}

// Creates the in-app notification and (unless the user opted out) emails it too.
const notify = (userId, message, link = '') => {
  db.prepare('INSERT INTO notifications (user_id,message,link) VALUES (?,?,?)').run(userId, message, link);
  const u = db.prepare('SELECT email, email_notify FROM users WHERE id=?').get(userId);
  if (u && u.email_notify) sendMail(u.email, message.replace(/^[^\p{L}\p{N}"]+/u, '').slice(0, 80), message, link);
};

const getProject = id => {
  const p = db.prepare(`SELECT p.*, g.name AS sdg_name, g.color AS sdg_color, u.name AS organizer_name
    FROM projects p JOIN sdgs g ON g.id = p.sdg_id JOIN users u ON u.id = p.organizer_id WHERE p.id = ?`).get(id);
  if (!p) throw notFound('Project');
  return row(p);
};
const ownProject = (req) => {
  const p = getProject(int(req.params.id));
  if (p.organizer_id !== req.user.id) throw forbid('You do not manage this project.');
  return p;
};
const isAcceptedMember = (projectId, userId) =>
  !!db.prepare("SELECT 1 FROM applications WHERE project_id=? AND user_id=? AND status='accepted'").get(projectId, userId);

// ---- public ---------------------------------------------------------------
app.get('/api/meta', (_req, res) => {
  res.json({
    sdgs: rows(db.prepare('SELECT * FROM sdgs ORDER BY id').all()),
    skills: rows(db.prepare('SELECT * FROM skills ORDER BY category, name').all()),
  });
});

app.get('/api/stats', (_req, res) => {
  const c = sql => db.prepare(sql).get().c;
  res.json({
    volunteers: c("SELECT COUNT(*) c FROM users WHERE role='volunteer'"),
    projects: c('SELECT COUNT(*) c FROM projects'),
    hours: c('SELECT COALESCE(SUM(logged_hours),0) c FROM tasks WHERE verified=1'),
    certificates: c('SELECT COUNT(*) c FROM certificates'),
    by_sdg: Object.fromEntries(db.prepare("SELECT sdg_id, COUNT(*) n FROM projects WHERE status='open' GROUP BY sdg_id").all().map(r => [r.sdg_id, r.n])),
  });
});

// ---- auth -----------------------------------------------------------------
app.post('/api/auth/register', (req, res) => {
  const name = text(req.body.name, 100, 'Name', true);
  const email = text(req.body.email, 200, 'Email', true).toLowerCase();
  const password = String(req.body.password || '');
  const role = req.body.role === 'organizer' ? 'organizer' : 'volunteer';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email.');
  if (password.length < 8) throw bad('Password must be at least 8 characters.');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw bad('That email is already registered.');
  const { hash, salt } = A.hashPassword(password);
  const id = tx(() => {
    const uid = Number(db.prepare('INSERT INTO users (name,email,password_hash,salt,role) VALUES (?,?,?,?,?)')
      .run(name, email, hash, salt, role).lastInsertRowid);
    if (role === 'volunteer') db.prepare('INSERT INTO volunteer_profiles (user_id) VALUES (?)').run(uid);
    return uid;
  });
  res.status(201).json({ token: A.createSession(id), user: { id, name, email, role } });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!u || !A.verifyPassword(String(req.body.password || ''), u.password_hash, u.salt))
    return res.status(401).json({ error: 'Incorrect email or password.' });
  res.json({ token: A.createSession(u.id), user: { id: u.id, name: u.name, email: u.email, role: u.role } });
});

app.post('/api/auth/logout', A.requireAuth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token=?').run(req.token);
  res.json({ ok: true });
});

app.use('/api/auth/oauth', require('./oauth').router);

// ---- volunteer profile ----------------------------------------------------
app.get('/api/me', A.requireAuth, (req, res) => {
  const out = { user: req.user };
  if (req.user.role === 'volunteer') {
    const p = row(db.prepare('SELECT * FROM volunteer_profiles WHERE user_id=?').get(req.user.id));
    out.profile = {
      ...p,
      skills: rows(db.prepare(`SELECT vs.skill_id, vs.level, s.name FROM volunteer_skills vs
                               JOIN skills s ON s.id=vs.skill_id WHERE vs.user_id=?`).all(req.user.id)),
      availability: rows(db.prepare('SELECT day,start_hour,end_hour FROM availability WHERE user_id=? ORDER BY day,start_hour').all(req.user.id)),
    };
  }
  res.json(out);
});

app.put('/api/me/profile', A.requireRole('volunteer'), (req, res) => {
  const b = req.body;
  const name = text(b.name ?? req.user.name, 100, 'Name', true);
  const bio = text(b.bio, 1000, 'Bio');
  const country = text(b.country, 80, 'Country');
  const hours = Math.min(80, Math.max(1, int(b.hours_per_week, 2)));
  const skills = (Array.isArray(b.skills) ? b.skills : []).slice(0, 40)
    .map(s => ({ skill_id: int(s.skill_id), level: Math.min(3, Math.max(1, int(s.level, 2))) }));
  const slots = cleanSlots(b.availability);
  tx(() => {
    db.prepare('UPDATE users SET name=? WHERE id=?').run(name, req.user.id);
    db.prepare(`INSERT INTO volunteer_profiles (user_id,bio,country,remote_ok,hours_per_week) VALUES (?,?,?,?,?)
                ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio, country=excluded.country,
                remote_ok=excluded.remote_ok, hours_per_week=excluded.hours_per_week`)
      .run(req.user.id, bio, country, b.remote_ok ? 1 : 0, hours);
    db.prepare('DELETE FROM volunteer_skills WHERE user_id=?').run(req.user.id);
    for (const s of skills) {
      if (!db.prepare('SELECT 1 FROM skills WHERE id=?').get(s.skill_id)) throw bad('Unknown skill.');
      db.prepare('INSERT OR REPLACE INTO volunteer_skills VALUES (?,?,?)').run(req.user.id, s.skill_id, s.level);
    }
    db.prepare('DELETE FROM availability WHERE user_id=?').run(req.user.id);
    slots.forEach(s => db.prepare('INSERT INTO availability (user_id,day,start_hour,end_hour) VALUES (?,?,?,?)').run(req.user.id, ...s));
  });
  res.json({ ok: true });
});

// ---- projects -------------------------------------------------------------
app.get('/api/projects', (req, res) => {
  const where = ["p.status = 'open'"], args = [];
  if (int(req.query.sdg) > 0) { where.push('p.sdg_id = ?'); args.push(int(req.query.sdg)); } // sdg=0 means "all goals"
  if (req.query.q) {
    where.push('(p.title LIKE ? OR p.description LIKE ? OR p.organization LIKE ?)');
    const q = `%${String(req.query.q).slice(0, 100)}%`; args.push(q, q, q);
  }
  if (req.query.remote === '1') where.push('p.remote = 1');
  const list = rows(db.prepare(`SELECT p.*, g.name AS sdg_name, g.color AS sdg_color,
      (SELECT COUNT(*) FROM applications a WHERE a.project_id=p.id AND a.status='accepted') AS members
    FROM projects p JOIN sdgs g ON g.id=p.sdg_id WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC, p.id DESC`).all(...args));
  const skillStmt = db.prepare('SELECT s.name, ps.importance FROM project_skills ps JOIN skills s ON s.id=ps.skill_id WHERE ps.project_id=?');
  list.forEach(p => { p.skills = rows(skillStmt.all(p.id)); });
  res.json(list);
});

app.get('/api/projects/:id', (req, res) => {
  const p = getProject(int(req.params.id));
  p.skills = rows(db.prepare(`SELECT ps.skill_id, ps.importance, s.name FROM project_skills ps
                              JOIN skills s ON s.id=ps.skill_id WHERE ps.project_id=?`).all(p.id));
  p.slots = rows(db.prepare('SELECT day,start_hour,end_hour FROM project_slots WHERE project_id=? ORDER BY day,start_hour').all(p.id));
  p.members = rows(db.prepare(`SELECT u.id, u.name FROM applications a JOIN users u ON u.id=a.user_id
                               WHERE a.project_id=? AND a.status='accepted'`).all(p.id));
  p.progress = row(db.prepare(`SELECT COUNT(*) total, COALESCE(SUM(status='done'),0) done,
                               COALESCE(SUM(CASE WHEN verified=1 THEN logged_hours END),0) hours
                               FROM tasks WHERE project_id=?`).get(p.id));
  if (req.user) {
    if (req.user.role === 'volunteer') {
      p.my_application = row(db.prepare('SELECT id,status,match_score FROM applications WHERE project_id=? AND user_id=?').get(p.id, req.user.id)) || null;
      p.match = M.scoreMatch(M.loadVolunteer(req.user.id), M.loadProject(p));
    }
    p.is_owner = p.organizer_id === req.user.id;
    p.is_member = isAcceptedMember(p.id, req.user.id);
  }
  res.json(p);
});

function saveProjectDetails(id, b) {
  const skills = (Array.isArray(b.skills) ? b.skills : []).slice(0, 30);
  for (const s of skills) {
    if (!db.prepare('SELECT 1 FROM skills WHERE id=?').get(int(s.skill_id))) throw bad('Unknown skill.');
    db.prepare('INSERT OR REPLACE INTO project_skills VALUES (?,?,?)').run(id, int(s.skill_id), int(s.importance) === 1 ? 1 : 2);
  }
  cleanSlots(b.slots).forEach(s => db.prepare('INSERT INTO project_slots (project_id,day,start_hour,end_hour) VALUES (?,?,?,?)').run(id, ...s));
}
function projectFields(b) {
  const sdg = int(b.sdg_id);
  if (!db.prepare('SELECT 1 FROM sdgs WHERE id=?').get(sdg)) throw bad('Pick an SDG.');
  return [text(b.title, 150, 'Title', true), text(b.organization, 150, 'Organization'),
    text(b.description, 4000, 'Description', true), sdg, text(b.country, 80, 'Country'),
    b.remote ? 1 : 0, Math.min(80, Math.max(1, int(b.hours_per_week, 4)))];
}

app.post('/api/projects', A.requireRole('organizer'), (req, res) => {
  const f = projectFields(req.body);
  const id = tx(() => {
    const pid = Number(db.prepare(`INSERT INTO projects (organizer_id,title,organization,description,sdg_id,country,remote,hours_per_week)
                                   VALUES (?,?,?,?,?,?,?,?)`).run(req.user.id, ...f).lastInsertRowid);
    saveProjectDetails(pid, req.body);
    return pid;
  });
  res.status(201).json({ id });
});

app.put('/api/projects/:id', A.requireRole('organizer'), (req, res) => {
  const p = ownProject(req);
  const f = projectFields(req.body);
  const status = req.body.status === 'closed' ? 'closed' : 'open';
  tx(() => {
    db.prepare(`UPDATE projects SET title=?,organization=?,description=?,sdg_id=?,country=?,remote=?,hours_per_week=?,status=? WHERE id=?`)
      .run(...f, status, p.id);
    db.prepare('DELETE FROM project_skills WHERE project_id=?').run(p.id);
    db.prepare('DELETE FROM project_slots WHERE project_id=?').run(p.id);
    saveProjectDetails(p.id, req.body);
  });
  res.json({ ok: true });
});

app.get('/api/me/projects', A.requireRole('organizer'), (req, res) => {
  res.json(rows(db.prepare(`SELECT p.*, g.name AS sdg_name, g.color AS sdg_color,
      (SELECT COUNT(*) FROM applications a WHERE a.project_id=p.id AND a.status='pending') AS pending,
      (SELECT COUNT(*) FROM applications a WHERE a.project_id=p.id AND a.status='accepted') AS members,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id=p.id) AS tasks
    FROM projects p JOIN sdgs g ON g.id=p.sdg_id WHERE p.organizer_id=? ORDER BY p.id DESC`).all(req.user.id)));
});

// ---- matching -------------------------------------------------------------
app.get('/api/matches/projects', A.requireRole('volunteer'), (req, res) => {
  const apps = new Map(db.prepare('SELECT project_id, status FROM applications WHERE user_id=?').all(req.user.id).map(r => [r.project_id, r.status]));
  res.json(M.matchProjectsForVolunteer(req.user.id).map(p => ({ ...p, applied: apps.has(p.id), application_status: apps.get(p.id) || null })));
});

app.get('/api/projects/:id/matches', A.requireRole('organizer'), (req, res) => {
  const p = ownProject(req);
  const applied = new Map(db.prepare('SELECT user_id, status FROM applications WHERE project_id=?').all(p.id).map(r => [r.user_id, r.status]));
  res.json(M.matchVolunteersForProject(p.id).map(v => ({ ...v, application_status: applied.get(v.id) || null })));
});

// ---- applications ---------------------------------------------------------
app.post('/api/projects/:id/apply', A.requireRole('volunteer'), (req, res) => {
  const p = getProject(int(req.params.id));
  if (p.status !== 'open') throw bad('This project is closed.');
  if (db.prepare('SELECT 1 FROM applications WHERE project_id=? AND user_id=?').get(p.id, req.user.id)) throw bad('You already applied.');
  const score = M.scoreMatch(M.loadVolunteer(req.user.id), M.loadProject(p)).score;
  db.prepare('INSERT INTO applications (project_id,user_id,message,match_score) VALUES (?,?,?,?)')
    .run(p.id, req.user.id, text(req.body.message, 1000, 'Message'), score);
  notify(p.organizer_id, `${req.user.name} applied to "${p.title}" (${score}% match).`, `#/project/${p.id}`);
  res.status(201).json({ ok: true, match_score: score });
});

app.get('/api/me/applications', A.requireRole('volunteer'), (req, res) => {
  res.json(rows(db.prepare(`SELECT a.id, a.status, a.match_score, a.created_at, p.id AS project_id, p.title, g.color AS sdg_color, g.id AS sdg_id
    FROM applications a JOIN projects p ON p.id=a.project_id JOIN sdgs g ON g.id=p.sdg_id
    WHERE a.user_id=? ORDER BY a.id DESC`).all(req.user.id)));
});

app.get('/api/projects/:id/applications', A.requireRole('organizer'), (req, res) => {
  const p = ownProject(req);
  res.json(rows(db.prepare(`SELECT a.id, a.status, a.message, a.match_score, a.created_at, u.id AS user_id, u.name
    FROM applications a JOIN users u ON u.id=a.user_id WHERE a.project_id=? ORDER BY a.match_score DESC`).all(p.id)));
});

// Volunteer nudges the organizer about a pending application (max once per 24 h).
app.post('/api/applications/:id/remind', A.requireRole('volunteer'), (req, res) => {
  const a = db.prepare(`SELECT a.*, p.title, p.organizer_id FROM applications a JOIN projects p ON p.id=a.project_id WHERE a.id=?`).get(int(req.params.id));
  if (!a || a.user_id !== req.user.id) throw notFound('Application');
  if (a.status !== 'pending') throw bad('This application has already been reviewed.');
  if (a.last_reminded_at && Date.now() - new Date(a.last_reminded_at) < 864e5) throw bad('You already sent a reminder in the last 24 hours.');
  db.prepare('UPDATE applications SET last_reminded_at=? WHERE id=?').run(new Date().toISOString(), a.id);
  notify(a.organizer_id, `⏰ Reminder: ${req.user.name} is waiting for your decision on their application to "${a.title}".`, `#/project/${a.project_id}`);
  res.json({ ok: true });
});

app.put('/api/applications/:id', A.requireRole('organizer'), (req, res) => {
  const a = db.prepare('SELECT a.*, p.organizer_id FROM applications a JOIN projects p ON p.id=a.project_id WHERE a.id=?').get(int(req.params.id));
  if (!a) throw notFound('Application');
  if (a.organizer_id !== req.user.id) throw forbid();
  if (!['accepted', 'declined'].includes(req.body.status)) throw bad('Status must be accepted or declined.');
  db.prepare('UPDATE applications SET status=? WHERE id=?').run(req.body.status, a.id);
  const proj = db.prepare('SELECT title FROM projects WHERE id=?').get(a.project_id);
  notify(a.user_id, req.body.status === 'accepted'
    ? `🎉 You were accepted to "${proj.title}"! Check your tasks.` : `Your application to "${proj.title}" was not accepted this time.`, `#/project/${a.project_id}`);
  res.json({ ok: true });
});

// ---- tasks ----------------------------------------------------------------
// Never expose the internal stored file name; clients just get has_file.
const pubTasks = list => list.map(({ file_key, ...t }) => ({ ...t, has_file: !!file_key }));
const taskSelect = `SELECT t.*, u.name AS assignee_name FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id`;

app.get('/api/projects/:id/tasks', A.requireAuth, (req, res) => {
  const p = getProject(int(req.params.id));
  if (p.organizer_id !== req.user.id && !isAcceptedMember(p.id, req.user.id)) throw forbid('Only the team can see tasks.');
  res.json(pubTasks(rows(db.prepare(`${taskSelect} WHERE t.project_id=? ORDER BY t.status='done', t.id`).all(p.id))));
});

app.post('/api/projects/:id/tasks', A.requireRole('organizer'), (req, res) => {
  const p = ownProject(req);
  let assignee = req.body.assignee_id ? int(req.body.assignee_id) : null;
  if (assignee && !isAcceptedMember(p.id, assignee)) throw bad('Assignee must be an accepted team member.');
  const id = db.prepare('INSERT INTO tasks (project_id,title,description,assignee_id,est_hours) VALUES (?,?,?,?,?)')
    .run(p.id, text(req.body.title, 150, 'Title', true), text(req.body.description, 1000, 'Description'),
      assignee, Math.min(500, Math.max(0.5, Number(req.body.est_hours) || 1))).lastInsertRowid;
  if (assignee) notify(assignee, `New task assigned to you in "${p.title}": ${String(req.body.title).trim()}`, `#/project/${p.id}`);
  res.status(201).json({ id: Number(id) });
});

app.put('/api/tasks/:id', A.requireAuth, (req, res) => {
  const t = db.prepare('SELECT t.*, p.organizer_id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=?').get(int(req.params.id));
  if (!t) throw notFound('Task');
  const b = req.body;
  const owner = t.organizer_id === req.user.id;
  const mine = t.assignee_id === req.user.id;
  if (!owner && !mine && !(b.claim && !t.assignee_id && isAcceptedMember(t.project_id, req.user.id))) throw forbid();

  let { status, logged_hours, assignee_id, verified } = t;
  const { title, description, est_hours } = t;
  const out = { title, description, est_hours };

  if (b.claim && !t.assignee_id && isAcceptedMember(t.project_id, req.user.id)) assignee_id = req.user.id;
  if (owner) {
    if (b.title !== undefined) out.title = text(b.title, 150, 'Title', true);
    if (b.description !== undefined) out.description = text(b.description, 1000, 'Description');
    if (b.est_hours !== undefined) out.est_hours = Math.min(500, Math.max(0.5, Number(b.est_hours) || 1));
    if (b.assignee_id !== undefined) {
      assignee_id = b.assignee_id ? int(b.assignee_id) : null;
      if (assignee_id && !isAcceptedMember(t.project_id, assignee_id)) throw bad('Assignee must be an accepted team member.');
    }
    if (b.verified !== undefined) {
      if (b.verified && t.status !== 'done') throw bad('Only completed tasks can be verified.');
      verified = b.verified ? 1 : 0;
    }
  }
  if (owner || mine || assignee_id === req.user.id) {
    if (b.status !== undefined) {
      if (!['todo', 'in_progress', 'done'].includes(b.status)) throw bad('Invalid status.');
      if (!assignee_id) throw bad('Assign the task before changing its status.');
      if (!owner && b.status === 'done' && t.status !== 'done' && !t.github_url) throw bad('Add your GitHub link under "Submit work" before marking this task as done.');
      status = b.status;
    }
    if (b.logged_hours !== undefined) {
      logged_hours = Number(b.logged_hours);
      if (!(logged_hours >= 0 && logged_hours <= 1000)) throw bad('Hours must be between 0 and 1000.');
    }
  }
  // Changing hours or reopening a verified task requires re-verification.
  if (!owner && (logged_hours !== t.logged_hours || status !== 'done')) verified = 0;
  const completed_at = status === 'done' ? (t.completed_at || new Date().toISOString()) : null;
  const ptitle = db.prepare('SELECT title FROM projects WHERE id=?').get(t.project_id).title;
  if (owner && assignee_id && assignee_id !== t.assignee_id) notify(assignee_id, `You were assigned "${out.title}" in "${ptitle}".`, `#/project/${t.project_id}`);
  if (owner && verified && !t.verified && assignee_id) notify(assignee_id, `✔ Your work on "${out.title}" was verified (${logged_hours} h).`, `#/project/${t.project_id}`);
  if (!owner && status === 'done' && t.status !== 'done') notify(t.organizer_id, `${req.user.name} marked "${out.title}" as done in "${ptitle}" — ready to verify.`, `#/project/${t.project_id}`);
  db.prepare(`UPDATE tasks SET title=?,description=?,est_hours=?,assignee_id=?,status=?,logged_hours=?,verified=?,completed_at=? WHERE id=?`)
    .run(out.title, out.description, out.est_hours, assignee_id, status, logged_hours, verified, completed_at, t.id);
  res.json({ ok: true });
});

// ---- task submissions: optional GitHub link + optional file ------------------
const UPLOAD_DIR = path.join(__dirname, '..', 'data', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const ALLOWED_EXT = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'zip', 'png', 'jpg', 'jpeg', 'gif']);
const MAX_UPLOAD = 10 * 1024 * 1024; // 10 MB

const loadTask = id => {
  const t = db.prepare('SELECT t.*, p.title AS ptitle, p.organizer_id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=?').get(int(id));
  if (!t) throw notFound('Task');
  return t;
};
const ownTask = (req) => { const t = loadTask(req.params.id); if (t.assignee_id !== req.user.id) throw forbid('Only the person assigned to this task can submit work.'); return t; };
const rmFile = key => { if (key) fs.rm(path.join(UPLOAD_DIR, path.basename(key)), { force: true }, () => {}); };

app.put('/api/tasks/:id/submission', A.requireRole('volunteer'), (req, res) => {
  const t = ownTask(req);
  let url = String(req.body.github_url || '').trim();
  if (!url) throw bad('A GitHub link is required.');
  {
    let u; try { u = new URL(url); } catch { throw bad('Enter a valid link, e.g. https://github.com/your-name/your-repo'); }
    if (u.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(u.hostname)) throw bad('Only https://github.com/... links are allowed.');
    if (url.length > 300) throw bad('That link is too long.');
    url = u.href;
  }
  db.prepare('UPDATE tasks SET github_url=? WHERE id=?').run(url, t.id);
  if (url && url !== t.github_url) notify(t.organizer_id, `${req.user.name} shared a GitHub link for "${t.title}" in "${t.ptitle}".`, `#/project/${t.project_id}`);
  res.json({ ok: true, github_url: url });
});

// Raw upload: the browser sends the file bytes as the body and the name in X-Filename.
app.post('/api/tasks/:id/file', A.requireRole('volunteer'), express.raw({ type: () => true, limit: MAX_UPLOAD }), (req, res) => {
  const t = ownTask(req);
  let name = '';
  try { name = decodeURIComponent(String(req.headers['x-filename'] || '')); } catch { /* keep empty */ }
  name = path.basename(name).replace(/[^\w.\- ]+/g, '_').slice(-100);
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (!name || !ALLOWED_EXT.has(ext)) throw bad(`File type not allowed. Allowed: ${[...ALLOWED_EXT].join(', ')}.`);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('The file is empty.');
  const key = crypto.randomBytes(16).toString('hex') + '.' + ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, key), req.body);
  rmFile(t.file_key); // replace any previous upload
  db.prepare('UPDATE tasks SET file_name=?, file_key=? WHERE id=?').run(name, key, t.id);
  notify(t.organizer_id, `${req.user.name} uploaded "${name}" for "${t.title}" in "${t.ptitle}".`, `#/project/${t.project_id}`);
  res.status(201).json({ ok: true, file_name: name });
});

app.get('/api/tasks/:id/file', A.requireAuth, (req, res) => {
  const t = loadTask(req.params.id);
  if (t.organizer_id !== req.user.id && t.assignee_id !== req.user.id && !isAcceptedMember(t.project_id, req.user.id)) throw forbid();
  if (!t.file_key) throw notFound('File');
  res.set('X-Content-Type-Options', 'nosniff');
  res.download(path.join(UPLOAD_DIR, path.basename(t.file_key)), t.file_name);
});

app.delete('/api/tasks/:id/file', A.requireAuth, (req, res) => {
  const t = loadTask(req.params.id);
  if (t.assignee_id !== req.user.id && t.organizer_id !== req.user.id) throw forbid();
  rmFile(t.file_key);
  db.prepare("UPDATE tasks SET file_name='', file_key='' WHERE id=?").run(t.id);
  res.json({ ok: true });
});

// Assignee asks the organizer to verify finished work (so the hours count toward a certificate).
app.post('/api/tasks/:id/request-verification', A.requireRole('volunteer'), (req, res) => {
  const t = db.prepare('SELECT t.*, p.title AS ptitle, p.organizer_id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=?').get(int(req.params.id));
  if (!t || t.assignee_id !== req.user.id) throw notFound('Task');
  if (t.status !== 'done') throw bad('Mark the task as done first.');
  if (t.verified) throw bad('This task is already verified.');
  if (!(t.logged_hours > 0)) throw bad('Log your hours before requesting verification.');
  notify(t.organizer_id, `${req.user.name} requests verification of "${t.title}" in "${t.ptitle}" (${t.logged_hours} h).`, `#/project/${t.project_id}`);
  res.json({ ok: true });
});

app.delete('/api/tasks/:id', A.requireRole('organizer'), (req, res) => {
  const t = db.prepare('SELECT t.id, p.organizer_id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=?').get(int(req.params.id));
  if (!t) throw notFound('Task');
  if (t.organizer_id !== req.user.id) throw forbid();
  rmFile(db.prepare('SELECT file_key FROM tasks WHERE id=?').get(t.id).file_key);
  db.prepare('DELETE FROM tasks WHERE id=?').run(t.id);
  res.json({ ok: true });
});

app.get('/api/me/tasks', A.requireRole('volunteer'), (req, res) => {
  res.json(pubTasks(rows(db.prepare(`SELECT t.*, p.title AS project_title FROM tasks t JOIN projects p ON p.id=t.project_id
    WHERE t.assignee_id=? ORDER BY t.status='done', t.id DESC`).all(req.user.id))));
});

// ---- certificates ---------------------------------------------------------
// Volunteer's verified contribution on a project.
const contribution = (projectId, userId) => row(db.prepare(`SELECT COUNT(*) tasks_done, COALESCE(SUM(logged_hours),0) hours
  FROM tasks WHERE project_id=? AND assignee_id=? AND status='done' AND verified=1`).get(projectId, userId));

app.get('/api/projects/:id/contributions', A.requireRole('organizer'), (req, res) => {
  const p = ownProject(req);
  const team = db.prepare("SELECT u.id, u.name FROM applications a JOIN users u ON u.id=a.user_id WHERE a.project_id=? AND a.status='accepted'").all(p.id);
  res.json(team.map(u => ({
    ...row(u), ...contribution(p.id, u.id),
    certificate: row(db.prepare('SELECT code, hours, issued_at FROM certificates WHERE project_id=? AND user_id=?').get(p.id, u.id)) || null,
  })));
});

app.post('/api/projects/:id/certificates', A.requireRole('organizer'), (req, res) => {
  const p = ownProject(req);
  const uid = int(req.body.user_id);
  if (!isAcceptedMember(p.id, uid)) throw bad('That volunteer is not on the team.');
  const c = contribution(p.id, uid);
  if (!c.tasks_done || c.hours <= 0) throw bad('Verify at least one completed task with logged hours first.');
  const existing = db.prepare('SELECT code FROM certificates WHERE project_id=? AND user_id=?').get(p.id, uid);
  if (existing) {
    db.prepare('UPDATE certificates SET hours=?, tasks_done=? WHERE code=?').run(c.hours, c.tasks_done, existing.code);
    return res.json({ code: existing.code, updated: true });
  }
  const code = 'SDG-' + crypto.randomBytes(5).toString('hex').toUpperCase();
  db.prepare('INSERT INTO certificates (code,user_id,project_id,hours,tasks_done) VALUES (?,?,?,?,?)').run(code, uid, p.id, c.hours, c.tasks_done);
  notify(uid, `🏅 You earned a contribution certificate for "${p.title}" (${c.hours} h).`, `#/certificate/${code}`);
  res.status(201).json({ code });
});

app.get('/api/me/certificates', A.requireRole('volunteer'), (req, res) => {
  res.json(rows(db.prepare(`SELECT c.code, c.hours, c.tasks_done, c.issued_at, p.title AS project_title, g.color AS sdg_color
    FROM certificates c JOIN projects p ON p.id=c.project_id JOIN sdgs g ON g.id=p.sdg_id
    WHERE c.user_id=? ORDER BY c.id DESC`).all(req.user.id)));
});

// Public: anyone can verify a certificate by its code.
app.get('/api/certificates/:code', (req, res) => {
  const c = db.prepare(`SELECT c.code, c.hours, c.tasks_done, c.issued_at, u.name AS volunteer_name,
      p.title AS project_title, p.organization, o.name AS organizer_name, g.id AS sdg_id, g.name AS sdg_name, g.color AS sdg_color
    FROM certificates c JOIN users u ON u.id=c.user_id JOIN projects p ON p.id=c.project_id
    JOIN users o ON o.id=p.organizer_id JOIN sdgs g ON g.id=p.sdg_id WHERE c.code=?`).get(String(req.params.code).toUpperCase());
  if (!c) throw notFound('Certificate');
  res.json(row(c));
});

// ---- notifications --------------------------------------------------------
app.get('/api/notifications', A.requireAuth, (req, res) => {
  res.json({
    unread: db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND is_read=0').get(req.user.id).c,
    email_notify: db.prepare('SELECT email_notify FROM users WHERE id=?').get(req.user.id).email_notify,
    items: rows(db.prepare('SELECT id,message,link,is_read,created_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30').all(req.user.id)),
  });
});
app.put('/api/me/preferences', A.requireAuth, (req, res) => {
  db.prepare('UPDATE users SET email_notify=? WHERE id=?').run(req.body.email_notify ? 1 : 0, req.user.id);
  res.json({ ok: true });
});
app.post('/api/notifications/read', A.requireAuth, (req, res) => {
  if (req.body.id) db.prepare('UPDATE notifications SET is_read=1 WHERE id=? AND user_id=?').run(int(req.body.id), req.user.id);
  else db.prepare('UPDATE notifications SET is_read=1 WHERE user_id=?').run(req.user.id);
  res.json({ ok: true });
});

// ---- static frontend + errors --------------------------------------------
app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown endpoint.' }));
app.use('/vendor/react', express.static(path.join(__dirname, '..', 'node_modules', 'react')));
app.use('/vendor/react-dom', express.static(path.join(__dirname, '..', 'node_modules', 'react-dom')));
app.use(express.static(path.join(__dirname, '..', 'public')));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'File too large (max 10 MB).' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong.' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  app.listen(PORT, () => console.log(`SDG Volunteer Platform running at http://localhost:${PORT}`));
}
module.exports = app;
