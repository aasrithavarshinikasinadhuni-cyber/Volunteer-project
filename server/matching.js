// Skill + availability + location matching between a volunteer and a project.
//
// score (0-100) = 60% skills + 25% availability + 15% location
//  - skills:       weighted coverage of the project's skills (required = 2x, nice-to-have = 1x),
//                  with partial credit by volunteer level (beginner .5, intermediate .75, expert 1)
//  - availability: overlapping weekly hours between volunteer and project time slots,
//                  compared with the hours the project needs (falls back to hours/week if no slots)
//  - location:     remote-friendly or same country
const { db } = require('./db');

const W = { skills: 0.6, availability: 0.25, location: 0.15 };
const LEVEL_CREDIT = { 1: 0.5, 2: 0.75, 3: 1 };

function overlapHours(a, b) {
  let total = 0;
  for (const x of a) {
    for (const y of b) {
      if (x.day !== y.day) continue;
      total += Math.max(0, Math.min(x.end_hour, y.end_hour) - Math.max(x.start_hour, y.start_hour));
    }
  }
  return total;
}

function scoreMatch(vol, proj) {
  // vol: { skills: Map(skill_id -> level), slots, hours_per_week, remote_ok, country }
  // proj: { skills: [{skill_id, name, importance}], slots, hours_per_week, remote, country }
  let got = 0, total = 0;
  const matched = [], missing = [];
  for (const ps of proj.skills) {
    total += ps.importance;
    const lvl = vol.skills.get(ps.skill_id);
    if (lvl) { got += ps.importance * LEVEL_CREDIT[lvl]; matched.push(ps.name); }
    else missing.push(ps.name);
  }
  const skillScore = total ? got / total : 0.5;

  let availScore;
  const need = Math.max(1, proj.hours_per_week);
  if (proj.slots.length && vol.slots.length) {
    const overlap = overlapHours(vol.slots, proj.slots);
    availScore = Math.min(1, overlap / Math.min(need, Math.max(1, vol.hours_per_week)));
  } else {
    availScore = Math.min(1, vol.hours_per_week / need);
  }

  const sameCountry = vol.country && proj.country &&
    vol.country.toLowerCase() === proj.country.toLowerCase();
  let locScore = 0;
  if (sameCountry) locScore = 1;
  else if (proj.remote && vol.remote_ok) locScore = 1;
  else if (proj.remote) locScore = 0.5;

  const score = Math.round(100 * (W.skills * skillScore + W.availability * availScore + W.location * locScore));
  return {
    score,
    breakdown: {
      skills: Math.round(skillScore * 100),
      availability: Math.round(availScore * 100),
      location: Math.round(locScore * 100),
    },
    matched, missing,
  };
}

// ---- loaders ---------------------------------------------------------
function loadVolunteer(userId) {
  const prof = db.prepare('SELECT * FROM volunteer_profiles WHERE user_id = ?').get(userId) ||
    { bio: '', country: '', remote_ok: 1, hours_per_week: 2 };
  const skills = new Map(
    db.prepare('SELECT skill_id, level FROM volunteer_skills WHERE user_id = ?').all(userId)
      .map(r => [r.skill_id, r.level]));
  const slots = db.prepare('SELECT day, start_hour, end_hour FROM availability WHERE user_id = ?').all(userId);
  return { ...prof, skills, slots };
}

function loadProject(p) {
  return {
    ...p,
    skills: db.prepare(`SELECT ps.skill_id, ps.importance, s.name FROM project_skills ps
                        JOIN skills s ON s.id = ps.skill_id WHERE ps.project_id = ?`).all(p.id),
    slots: db.prepare('SELECT day, start_hour, end_hour FROM project_slots WHERE project_id = ?').all(p.id),
  };
}

// Ranked open projects for one volunteer.
function matchProjectsForVolunteer(userId, limit = 50) {
  const vol = loadVolunteer(userId);
  const rows = db.prepare(`SELECT p.*, g.name AS sdg_name, g.color AS sdg_color FROM projects p
                           JOIN sdgs g ON g.id = p.sdg_id WHERE p.status = 'open'`).all();
  return rows.map(p => ({ ...plain(p), match: scoreMatch(vol, loadProject(p)) }))
    .sort((a, b) => b.match.score - a.match.score).slice(0, limit);
}

// Ranked volunteers for one project.
function matchVolunteersForProject(projectId, limit = 50) {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!p) return [];
  const proj = loadProject(p);
  const users = db.prepare(`SELECT u.id, u.name, vp.country, vp.hours_per_week
                            FROM users u JOIN volunteer_profiles vp ON vp.user_id = u.id
                            WHERE u.role = 'volunteer'`).all();
  return users.map(u => ({ ...plain(u), match: scoreMatch(loadVolunteer(u.id), proj) }))
    .sort((a, b) => b.match.score - a.match.score).slice(0, limit);
}

const plain = o => ({ ...o }); // node:sqlite rows have a null prototype; normalise

module.exports = { scoreMatch, loadVolunteer, loadProject, matchProjectsForVolunteer, matchVolunteersForProject };
