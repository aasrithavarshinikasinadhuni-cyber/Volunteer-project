// Seeds reference data (17 SDGs, skills) and, on an empty database, demo accounts + projects.
// Usage: node server/seed.js [--reset]
const fs = require('fs');
const { db, tx, DB_PATH } = require('./db');
const { hashPassword } = require('./auth');

const SDGS = [
  ['No Poverty', '#E5243B'], ['Zero Hunger', '#DDA63A'], ['Good Health and Well-being', '#4C9F38'],
  ['Quality Education', '#C5192D'], ['Gender Equality', '#FF3A21'], ['Clean Water and Sanitation', '#26BDE2'],
  ['Affordable and Clean Energy', '#FCC30B'], ['Decent Work and Economic Growth', '#A21942'],
  ['Industry, Innovation and Infrastructure', '#FD6925'], ['Reduced Inequalities', '#DD1367'],
  ['Sustainable Cities and Communities', '#FD9D24'], ['Responsible Consumption and Production', '#BF8B2E'],
  ['Climate Action', '#3F7E44'], ['Life Below Water', '#0A97D9'], ['Life on Land', '#56C02B'],
  ['Peace, Justice and Strong Institutions', '#00689D'], ['Partnerships for the Goals', '#19486A'],
];

const SKILLS = {
  Tech: ['Web Development', 'Data Analysis', 'Mobile Development', 'GIS & Mapping', 'UX Design', 'Cybersecurity'],
  Education: ['Teaching', 'Tutoring', 'Curriculum Design', 'Language Translation'],
  Health: ['First Aid', 'Public Health', 'Nutrition', 'Counseling'],
  Environment: ['Environmental Science', 'Agriculture', 'Water Engineering', 'Renewable Energy'],
  Business: ['Project Management', 'Fundraising', 'Grant Writing', 'Marketing', 'Accounting', 'Legal Advice'],
  Creative: ['Graphic Design', 'Photography', 'Video Editing', 'Writing'],
};

function seedReference() {
  const insSdg = db.prepare('INSERT OR IGNORE INTO sdgs (id, name, color) VALUES (?,?,?)');
  SDGS.forEach(([n, c], i) => insSdg.run(i + 1, n, c));
  const insSkill = db.prepare('INSERT OR IGNORE INTO skills (name, category) VALUES (?,?)');
  for (const [cat, list] of Object.entries(SKILLS)) list.forEach(s => insSkill.run(s, cat));
}

const sid = name => db.prepare('SELECT id FROM skills WHERE name = ?').get(name).id;

function seedDemo() {
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) return false;
  const addUser = (name, email, role) => {
    const { hash, salt } = hashPassword('demo1234');
    return Number(db.prepare('INSERT INTO users (name,email,password_hash,salt,role) VALUES (?,?,?,?,?)')
      .run(name, email, hash, salt, role).lastInsertRowid);
  };
  const addVol = (name, email, country, hours, remote, skills, slots, bio) => {
    const id = addUser(name, email, 'volunteer');
    db.prepare('INSERT INTO volunteer_profiles (user_id,bio,country,remote_ok,hours_per_week) VALUES (?,?,?,?,?)')
      .run(id, bio, country, remote, hours);
    skills.forEach(([s, l]) => db.prepare('INSERT INTO volunteer_skills VALUES (?,?,?)').run(id, sid(s), l));
    slots.forEach(([d, a, b]) => db.prepare('INSERT INTO availability (user_id,day,start_hour,end_hour) VALUES (?,?,?,?)').run(id, d, a, b));
    return id;
  };
  const addProj = (org, o, skills, slots) => {
    const id = Number(db.prepare(`INSERT INTO projects (organizer_id,title,organization,description,sdg_id,country,remote,hours_per_week)
      VALUES (?,?,?,?,?,?,?,?)`).run(org, o.title, o.organization, o.description, o.sdg, o.country, o.remote, o.hours).lastInsertRowid);
    skills.forEach(([s, imp]) => db.prepare('INSERT INTO project_skills VALUES (?,?,?)').run(id, sid(s), imp));
    slots.forEach(([d, a, b]) => db.prepare('INSERT INTO project_slots (project_id,day,start_hour,end_hour) VALUES (?,?,?,?)').run(id, d, a, b));
    return id;
  };

  tx(() => {
    const org1 = addUser('Amina Okafor', 'organizer@demo.org', 'organizer');
    const org2 = addUser('Luis Herrera', 'luis@demo.org', 'organizer');

    const p1 = addProj(org1, {
      title: 'Open Water-Quality Dashboard', organization: 'CleanWater Kenya', sdg: 6, country: 'Kenya', remote: 1, hours: 4,
      description: 'Build a public dashboard that visualises community borehole water-quality readings so villages can see when water is unsafe.',
    }, [['Web Development', 2], ['Data Analysis', 2], ['UX Design', 1]], [[2, 14, 18], [4, 14, 18]]);
    const p2 = addProj(org1, {
      title: 'Evening Maths Tutoring for Girls', organization: 'Bright Futures Foundation', sdg: 4, country: 'India', remote: 1, hours: 3,
      description: 'Weekly online maths tutoring sessions for girls in grades 8-10 preparing for board exams.',
    }, [['Tutoring', 2], ['Teaching', 1], ['Language Translation', 1]], [[1, 12, 15], [3, 12, 15]]);
    const p3 = addProj(org2, {
      title: 'Mangrove Restoration Mapping', organization: 'Costa Verde Alliance', sdg: 13, country: 'Brazil', remote: 1, hours: 5,
      description: 'Map degraded mangrove areas from satellite imagery and prioritise sites for replanting.',
    }, [['GIS & Mapping', 2], ['Environmental Science', 2], ['Data Analysis', 1]], [[6, 10, 16]]);
    const p4 = addProj(org2, {
      title: 'Community Nutrition Workshops', organization: 'Salud Para Todos', sdg: 3, country: 'Mexico', remote: 0, hours: 6,
      description: 'Run in-person nutrition and first-aid workshops in rural clinics around Oaxaca.',
    }, [['Nutrition', 2], ['First Aid', 2], ['Public Health', 1], ['Language Translation', 1]], [[6, 9, 15]]);
    const p5 = addProj(org1, {
      title: 'Grant Writing for Women-Led Farms', organization: 'Harvest Her', sdg: 5, country: 'Ghana', remote: 1, hours: 3,
      description: 'Help women-led farming cooperatives prepare funding applications and budgets.',
    }, [['Grant Writing', 2], ['Writing', 1], ['Accounting', 1]], [[2, 9, 12], [5, 9, 12]]);

    const v1 = addVol('Priya Nair', 'volunteer@demo.org', 'India', 5, 1,
      [['Web Development', 3], ['Data Analysis', 2], ['UX Design', 2], ['Tutoring', 2]],
      [[2, 13, 19], [4, 14, 17], [6, 9, 12]], 'Full-stack developer who loves open data and education projects.');
    addVol('Carlos Mendes', 'carlos@demo.org', 'Brazil', 6, 1,
      [['GIS & Mapping', 3], ['Environmental Science', 2], ['Data Analysis', 2]], [[6, 9, 17], [0, 10, 14]], 'GIS analyst working in coastal conservation.');
    addVol('Sofia Ruiz', 'sofia@demo.org', 'Mexico', 8, 0,
      [['Nutrition', 3], ['First Aid', 2], ['Public Health', 2], ['Language Translation', 2]], [[6, 8, 16]], 'Nurse and nutritionist.');
    addVol('Kwame Mensah', 'kwame@demo.org', 'Ghana', 4, 1,
      [['Grant Writing', 3], ['Writing', 2], ['Accounting', 2], ['Fundraising', 2]], [[2, 8, 13], [5, 8, 13]], 'Nonprofit finance specialist.');

    // A finished example so certificates / task tracking have demo content.
    db.prepare("INSERT INTO applications (project_id,user_id,status,match_score) VALUES (?,?,'accepted',90)").run(p1, v1);
    const t = db.prepare(`INSERT INTO tasks (project_id,title,description,assignee_id,status,est_hours,logged_hours,verified,completed_at)
                          VALUES (?,?,?,?,?,?,?,?,?)`);
    t.run(p1, 'Design dashboard wireframes', 'Low-fi wireframes for the public view.', v1, 'done', 4, 5, 1, new Date().toISOString());
    t.run(p1, 'Build chart components', 'Line + map charts for readings.', v1, 'in_progress', 8, 3, 0, null);
    t.run(p1, 'Write API integration docs', '', null, 'todo', 3, 0, 0, null);
  });
  return true;
}

// Extra demo projects so every one of the 17 goals has something to browse.
// Idempotent: runs at every start and only inserts titles that are missing.
const MORE = [
  [1, 'Microfinance Literacy Workshops', 'Pathway Credit Circles', 'Philippines', 1, 3, 'Teach savings, budgeting and small-loan basics to women entrepreneurs through short online workshops.', [['Accounting', 2], ['Teaching', 1], ['Language Translation', 1]], [[6, 8, 12]]],
  [2, 'Community Garden Planning', 'Grow Together Uganda', 'Uganda', 1, 3, 'Design planting calendars and crop plans for school gardens that supply meals to local children.', [['Agriculture', 2], ['Nutrition', 1], ['Project Management', 1]], [[3, 9, 12]]],
  [7, 'Solar Mini-Grid Feasibility Study', 'Bright Villages Nigeria', 'Nigeria', 1, 5, 'Analyse sunlight and demand data to decide where small solar grids can power clinics and schools.', [['Renewable Energy', 2], ['Data Analysis', 2], ['GIS & Mapping', 1]], [[2, 10, 14], [4, 10, 14]]],
  [8, 'Job-Readiness CV Clinic for Youth', 'Skills Bridge SA', 'South Africa', 1, 3, 'Review CVs and run mock interviews for young job-seekers entering the workforce.', [['Writing', 2], ['Counseling', 1], ['Marketing', 1]], [[1, 13, 16], [5, 13, 16]]],
  [9, 'Rural Clinic Booking App', 'OpenHealth Labs', 'India', 1, 6, 'Build a lightweight appointment-booking app that works on low-bandwidth phones for rural clinics.', [['Mobile Development', 2], ['UX Design', 2], ['Cybersecurity', 1]], [[2, 12, 16], [4, 12, 16]]],
  [10, 'Accessible Website Audit for Charities', 'Include Everyone UK', 'United Kingdom', 1, 4, 'Audit small charity websites against accessibility guidelines and fix the most important issues.', [['Web Development', 2], ['UX Design', 2], ['Writing', 1]], [[6, 10, 14]]],
  [11, 'Neighbourhood Safe-Routes Map', 'Ciudad Segura', 'Colombia', 1, 4, 'Map safe walking and cycling routes to schools using community photos and open map data.', [['GIS & Mapping', 2], ['Photography', 1], ['Data Analysis', 1]], [[0, 14, 18]]],
  [12, 'Food-Waste Awareness Campaign', 'Zero Waste Kitchen', 'Germany', 1, 4, 'Create posters, short videos and social posts that help households waste less food.', [['Marketing', 2], ['Graphic Design', 2], ['Video Editing', 1]], [[3, 17, 20]]],
  [14, 'Beach Clean-up Data Tracker', 'Blue Tides Indonesia', 'Indonesia', 1, 4, 'Build a simple tracker so beach clean-up volunteers can record and chart the plastic they collect.', [['Data Analysis', 2], ['Environmental Science', 1], ['Web Development', 1]], [[6, 6, 10]]],
  [15, 'Reforestation Volunteer Coordinator', 'Selva Viva', 'Costa Rica', 1, 5, 'Coordinate tree-planting days, track survival rates and report progress to funders.', [['Project Management', 2], ['Environmental Science', 2], ['Agriculture', 1]], [[2, 15, 19]]],
  [16, 'Legal Aid Document Translation', 'Justice For All Network', 'Spain', 1, 4, 'Translate and simplify legal aid guides for refugees and asylum seekers.', [['Legal Advice', 2], ['Language Translation', 2], ['Writing', 1]], [[1, 9, 13], [3, 9, 13]]],
  [17, 'NGO Grant Database Builder', 'Partners in Progress', 'Canada', 1, 3, 'Collect and organise open grant opportunities into a searchable database for small NGOs.', [['Grant Writing', 2], ['Data Analysis', 1], ['Web Development', 1]], [[4, 14, 17]]],
];

// Second batch (10th value = which demo organizer owns it). Same idempotent seeding as above.
const O1 = 'organizer@demo.org', O2 = 'luis@demo.org';
MORE.push(
  [4, 'Coding Club for Teenagers', 'Code For Kids Nairobi', 'Kenya', 1, 3, 'Run weekly beginner web-coding sessions for teenagers who have never programmed before.', [['Teaching', 2], ['Web Development', 2], ['Curriculum Design', 1]], [[6, 9, 12]], O2],
  [3, 'Mental Health Peer-Support Training', 'MindBridge', 'Australia', 1, 3, 'Help design and deliver short online training for community peer-support volunteers.', [['Counseling', 2], ['Public Health', 1], ['Writing', 1]], [[2, 9, 12], [4, 9, 12]], O1],
  [6, 'Rainwater Harvesting Design Guide', 'Aqua Hope', 'Bangladesh', 1, 4, 'Produce an illustrated how-to guide for building low-cost rainwater collection systems in villages.', [['Water Engineering', 2], ['Writing', 1], ['Graphic Design', 1]], [[3, 8, 12]], O2],
  [13, 'Climate Story Video Series', 'Planet Voices', 'Philippines', 1, 5, 'Edit short documentary videos that share how local communities are adapting to climate change.', [['Video Editing', 2], ['Writing', 1], ['Photography', 1]], [[0, 10, 15]], O1],
  [5, 'Women in Tech Mentorship Matching', 'She Leads Tech', 'Nigeria', 1, 2, 'Pair early-career women with mentors, schedule sessions and track progress.', [['Project Management', 2], ['Counseling', 1], ['Web Development', 1]], [[2, 16, 19]], O2],
  [10, 'Sign Language Learning Videos', 'Deaf Voices Collective', 'Brazil', 1, 4, 'Produce captioned video lessons that teach everyday sign language to hearing neighbours and families.', [['Video Editing', 2], ['Language Translation', 2], ['Teaching', 1]], [[6, 13, 17]], O1],
  [11, 'Urban Heat Island Data Mapping', 'CoolCity Lab', 'India', 1, 5, 'Map the hottest neighbourhoods using satellite data to guide where to plant trees and build shade.', [['GIS & Mapping', 2], ['Data Analysis', 2], ['Environmental Science', 1]], [[1, 11, 15], [3, 11, 15]], O2],
  [2, 'Food Bank Logistics Dashboard', 'FoodShare Network', 'United States', 1, 4, 'Build a dashboard that matches surplus food donations with food banks in need.', [['Data Analysis', 2], ['Web Development', 1], ['Project Management', 1]], [[4, 18, 21]], O1],
  [16, 'Anti-Fraud Awareness for Seniors', 'SafeNet Seniors', 'United Kingdom', 1, 3, 'Deliver online talks that help older people spot scams and protect their accounts.', [['Cybersecurity', 2], ['Teaching', 1], ['Writing', 1]], [[2, 10, 13]], O2],
  [7, 'Home Energy Saving Toolkit', 'WattWise', 'Mexico', 1, 3, 'Create a friendly printable toolkit that shows households how to cut their electricity use.', [['Graphic Design', 2], ['Writing', 2], ['Renewable Energy', 1]], [[5, 14, 17]], O1],
  [1, 'Emergency Relief Fundraising Campaign', 'ReliefLink', 'Pakistan', 1, 5, 'Plan and run an online fundraising campaign for families affected by flooding.', [['Fundraising', 2], ['Marketing', 2], ['Photography', 1]], [[6, 12, 17]], O2],
  [15, 'Wildlife Camera-Trap Image Labelling', 'Savanna Watch', 'Tanzania', 1, 2, 'Label animals in camera-trap photos so rangers can track endangered species.', [['Environmental Science', 2], ['Data Analysis', 1]], [[0, 8, 12], [6, 8, 12]], O1],
  [12, 'Repair Café Volunteer Training', 'Fix It Together', 'Netherlands', 0, 4, 'Train neighbours to run a monthly repair café that keeps electronics and clothes out of landfill.', [['Teaching', 2], ['Project Management', 1]], [[6, 10, 14]], O2],
  [9, 'Open Data Portal for Local Government', 'CivicTech Africa', 'Ghana', 1, 5, 'Publish municipal budgets and service data as an open, searchable website for citizens.', [['Web Development', 2], ['Data Analysis', 2], ['UX Design', 1]], [[2, 14, 18], [4, 14, 18]], O1],
);

function seedCatalog() {
  const byEmail = db.prepare("SELECT id FROM users WHERE email=? AND role='organizer'");
  const fallback = db.prepare("SELECT id FROM users WHERE email IN ('organizer@demo.org','luis@demo.org') AND role='organizer' ORDER BY id LIMIT 1").get();
  if (!fallback) return 0; // no demo organizer in this database: nothing to attach projects to
  let added = 0;
  tx(() => {
    for (const [sdg, title, org, country, remote, hours, desc, skills, slots, ownerEmail] of MORE) {
      const owner = (ownerEmail && byEmail.get(ownerEmail)) || fallback;
      if (db.prepare('SELECT 1 FROM projects WHERE title=?').get(title)) continue;
      const id = Number(db.prepare(`INSERT INTO projects (organizer_id,title,organization,description,sdg_id,country,remote,hours_per_week)
        VALUES (?,?,?,?,?,?,?,?)`).run(owner.id, title, org, desc, sdg, country, remote, hours).lastInsertRowid);
      skills.forEach(([s, imp]) => db.prepare('INSERT INTO project_skills VALUES (?,?,?)').run(id, sid(s), imp));
      slots.forEach(([d, a, b]) => db.prepare('INSERT INTO project_slots (project_id,day,start_hour,end_hour) VALUES (?,?,?,?)').run(id, d, a, b));
      added++;
    }
  });
  return added;
}

function main() {
  if (process.argv.includes('--reset')) {
    // Empty every table instead of deleting the file: Windows refuses to delete a database file
    // that the running server (or OneDrive) has open, which caused "EPERM: permission denied".
    db.exec('PRAGMA foreign_keys = OFF');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    tables.forEach(t => db.exec(`DELETE FROM "${t.name}"`));
    db.exec("DELETE FROM sqlite_sequence");
    db.exec('PRAGMA foreign_keys = ON');
    console.log('All data cleared.');
  }
  seedReference();
  const seeded = seedDemo();
  seedCatalog();
  console.log(seeded ? 'Seeded reference data and demo accounts.' : 'Reference data ensured; demo data skipped (users exist).');
}

if (require.main === module) main();
module.exports = { seedReference, seedDemo, seedCatalog };
