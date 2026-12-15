// OAuth flow test against a mock provider (no real Google account needed). Run: npm run test:oauth
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `oauth-test-${Date.now()}.db`);
process.env.SEED_DEMO = '0'; process.env.APP_URL = 'http://localhost:3199';
process.env.GOOGLE_CLIENT_ID = 'cid'; process.env.GOOGLE_CLIENT_SECRET = 'secret';
const assert = require('assert'); const http = require('http');
const app = require('../server/index.js'); const { PROVIDERS } = require('../server/oauth.js');

let profile = { email: 'New.Person@Example.com', name: 'New Person', verified: true };
const mock = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ access_token: 'tok' })); }).listen(0, () => {
  PROVIDERS.google.token = `http://localhost:${mock.address().port}/token`;
  PROVIDERS.google.profile = async () => profile;
  const server = app.listen(3199, async () => {
    const B = 'http://localhost:3199';
    const login = async role => {                       // start -> (provider) -> callback -> exchange
      const s = await fetch(`${B}/api/auth/oauth/google/start?role=${role}`, { redirect: 'manual' });
      const loc = new URL(s.headers.get('location')); assert.strictEqual(loc.host, 'accounts.google.com');
      assert.strictEqual(loc.searchParams.get('redirect_uri'), `${B}/api/auth/oauth/google/callback`);
      const cb = await fetch(`${B}/api/auth/oauth/google/callback?code=abc&state=${loc.searchParams.get('state')}`, { redirect: 'manual' });
      return cb.headers.get('location');
    };
    const exchange = code => fetch(`${B}/api/auth/oauth/exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }).then(async r => ({ s: r.status, d: await r.json() }));
    try {
      const provs = await (await fetch(`${B}/api/auth/oauth/providers`)).json();
      assert.deepStrictEqual(provs.map(p => [p.id, p.enabled]), [['google', true], ['github', false], ['linkedin', false], ['microsoft', false]]);
      const off = await fetch(`${B}/api/auth/oauth/github/start`, { redirect: 'manual' });
      assert.ok(decodeURIComponent(off.headers.get('location')).includes('not configured'), 'unconfigured provider is refused');

      // new account via Google, as organizer
      const loc1 = await login('organizer'); assert.ok(loc1.startsWith('/#/oauth?code='));
      const code = loc1.split('code=')[1];
      const ex = await exchange(code);
      assert.strictEqual(ex.s, 200); assert.strictEqual(ex.d.isNew, true); assert.strictEqual(ex.d.user.role, 'organizer');
      assert.strictEqual(ex.d.user.email, 'new.person@example.com');
      const me = await fetch(`${B}/api/me`, { headers: { Authorization: 'Bearer ' + ex.d.token } }).then(r => r.json());
      assert.strictEqual(me.user.name, 'New Person');
      assert.strictEqual((await exchange(code)).s, 400, 'one-time code cannot be replayed');

      // same Google account again -> same user, not new
      const ex2 = await exchange((await login('volunteer')).split('code=')[1]);
      assert.strictEqual(ex2.d.isNew, false); assert.strictEqual(ex2.d.user.id, ex.d.user.id);

      // provider that does not verify the email must not log into an existing account
      profile = { email: 'new.person@example.com', name: 'x', verified: false };
      assert.ok(decodeURIComponent(await login('volunteer')).includes('already has an account'));

      // bad / reused state
      const bad = await fetch(`${B}/api/auth/oauth/google/callback?code=abc&state=nope`, { redirect: 'manual' });
      assert.ok(decodeURIComponent(bad.headers.get('location')).includes('expired'));
      console.log('OAuth tests passed ✔'); process.exitCode = 0;
    } catch (e) { console.error('FAILED:', e); process.exitCode = 1; }
    server.close(); mock.close(); setTimeout(() => process.exit(), 100);
  });
});
