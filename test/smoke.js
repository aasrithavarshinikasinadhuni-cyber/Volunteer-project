// End-to-end API smoke test on a throwaway database.  Run: npm test
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `vol-test-${Date.now()}.db`);
process.env.SEED_DEMO = '0';
const assert = require('assert');
const app = require('../server/index.js');

const server = app.listen(0, async () => {
  const base = `http://localhost:${server.address().port}/api`;
  const call = async (tok, method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  try {
    const org = (await call(null, 'POST', '/auth/register', { name: 'Org', email: 'o@x.org', password: 'password1', role: 'organizer' })).data.token;
    const vol = (await call(null, 'POST', '/auth/register', { name: 'Vol', email: 'v@x.org', password: 'password1', role: 'volunteer' })).data.token;
    const vol2 = (await call(null, 'POST', '/auth/register', { name: 'Other', email: 'v2@x.org', password: 'password1', role: 'volunteer' })).data.token;
    assert.strictEqual((await call(null, 'POST', '/auth/login', { email: 'v@x.org', password: 'wrong' })).status, 401);

    const { skills } = (await call(null, 'GET', '/meta')).data;
    const web = skills.find(s => s.name === 'Web Development').id, data = skills.find(s => s.name === 'Data Analysis').id;

    // volunteer profile
    await call(vol, 'PUT', '/me/profile', { country: 'India', hours_per_week: 5, remote_ok: true,
      skills: [{ skill_id: web, level: 3 }], availability: [{ day: 2, start_hour: 14, end_hour: 18 }] });

    // project + matching
    assert.strictEqual((await call(vol, 'POST', '/projects', {})).status, 403, 'volunteers cannot create projects');
    const pid = (await call(org, 'POST', '/projects', { title: 'Dash', description: 'd', sdg_id: 6, remote: true, hours_per_week: 4,
      skills: [{ skill_id: web, importance: 2 }, { skill_id: data, importance: 2 }], slots: [{ day: 2, start_hour: 14, end_hour: 18 }] })).data.id;
    assert.strictEqual((await call(null, 'GET', '/projects?sdg=0&q=')).data.length, 1, 'sdg=0 means all goals');
    const m = (await call(vol, 'GET', '/matches/projects')).data[0].match;
    assert.strictEqual(m.breakdown.skills, 50); assert.strictEqual(m.breakdown.availability, 100); assert.strictEqual(m.score, 70);
    const m2 = (await call(vol2, 'GET', '/matches/projects')).data[0].match;
    assert.ok(m2.score < m.score, 'unskilled volunteer ranks lower');
    assert.strictEqual((await call(org, 'GET', `/projects/${pid}/matches`)).data[0].name, 'Vol');

    // apply / accept
    assert.strictEqual((await call(vol, 'POST', `/projects/${pid}/apply`, { message: 'hi' })).status, 201);
    assert.strictEqual((await call(vol, 'POST', `/projects/${pid}/apply`, {})).status, 400, 'duplicate apply blocked');
    assert.strictEqual((await call(vol, 'GET', `/projects/${pid}/tasks`)).status, 403, 'non-member cannot see tasks');
    const appId = (await call(org, 'GET', `/projects/${pid}/applications`)).data[0].id;
    assert.strictEqual((await call(vol, 'PUT', `/applications/${appId}`, { status: 'accepted' })).status, 403);
    await call(org, 'PUT', `/applications/${appId}`, { status: 'accepted' });
    // notifications: organizer told about the application, volunteer told about acceptance
    assert.ok((await call(org, 'GET', '/notifications')).data.items.some(i => /applied/.test(i.message)));
    const vn = (await call(vol, 'GET', '/notifications')).data;
    assert.strictEqual(vn.unread, 1); assert.ok(/accepted/.test(vn.items[0].message));
    await call(vol, 'POST', '/notifications/read', {});
    assert.strictEqual((await call(vol, 'GET', '/notifications')).data.unread, 0);
    assert.strictEqual((await call(vol2, 'GET', '/notifications')).data.unread, 0, 'others see nothing');
    assert.strictEqual((await call(vol, 'GET', '/notifications')).data.email_notify, 1);
    await call(vol, 'PUT', '/me/preferences', { email_notify: false });
    assert.strictEqual((await call(vol, 'GET', '/notifications')).data.email_notify, 0, 'email opt-out saved');

    // tasks
    const uid = (await call(vol, 'GET', '/me')).data.user.id;
    const tid = (await call(org, 'POST', `/projects/${pid}/tasks`, { title: 'T1', assignee_id: uid, est_hours: 3 })).data.id;
    assert.strictEqual((await call(vol2, 'PUT', `/tasks/${tid}`, { status: 'done' })).status, 403, 'stranger cannot edit task');
    assert.strictEqual((await call(org, 'POST', `/projects/${pid}/certificates`, { user_id: uid })).status, 400, 'no cert before verified work');
    assert.strictEqual((await call(vol, 'PUT', `/tasks/${tid}`, { status: 'done' })).status, 400, 'cannot finish without GitHub link');
    assert.strictEqual((await call(vol, 'PUT', `/tasks/${tid}/submission`, { github_url: '' })).status, 400, 'link required');
    assert.strictEqual((await call(vol, 'PUT', `/tasks/${tid}/submission`, { github_url: 'https://github.com/vol/repo' })).status, 200);
    await call(vol, 'PUT', `/tasks/${tid}`, { status: 'done', logged_hours: 3.5, verified: true });   // verified flag must be ignored for volunteers
    assert.strictEqual((await call(vol, 'GET', '/me/tasks')).data[0].verified, 0);
    assert.strictEqual((await call(org, 'POST', `/projects/${pid}/certificates`, { user_id: uid })).status, 400);
    await call(org, 'PUT', `/tasks/${tid}`, { verified: true });

    // certificate
    const cert = await call(org, 'POST', `/projects/${pid}/certificates`, { user_id: uid });
    assert.strictEqual(cert.status, 201);
    const pub = await call(null, 'GET', `/certificates/${cert.data.code}`);
    assert.strictEqual(pub.data.hours, 3.5); assert.strictEqual(pub.data.volunteer_name, 'Vol');
    assert.strictEqual((await call(null, 'GET', '/certificates/NOPE')).status, 404);
    assert.strictEqual((await call(vol, 'GET', '/me/certificates')).data.length, 1);
    console.log('All smoke tests passed ✔');
    process.exitCode = 0;
  } catch (e) { console.error('FAILED:', e); process.exitCode = 1; }
  server.close(); setTimeout(() => process.exit(), 100);
});
