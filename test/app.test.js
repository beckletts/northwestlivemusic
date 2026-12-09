'use strict';

process.env.DB_DIR = ':memory:';
process.env.NODE_ENV = 'test';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { close } = require('../src/db');

let server;
let base;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await close();
});

/** Minimal browser: keeps cookies, reads the CSRF token, never follows redirects. */
function client() {
  const jar = new Map();
  const store = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (v === '' || /Expires=Thu, 01 Jan 1970/i.test(c)) jar.delete(k);
      else jar.set(k, v);
    }
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const self = {
    jar,
    async get(path, headers = {}) {
      const res = await fetch(base + path, { redirect: 'manual', headers: { cookie: cookie(), ...headers } });
      store(res);
      return { res, text: await res.text() };
    },
    async post(path, data = {}, { csrf = true } = {}) {
      if (!jar.has('nwlm_csrf')) await self.get('/');
      const body = new URLSearchParams({ ...(csrf ? { _csrf: decodeURIComponent(jar.get('nwlm_csrf')) } : {}), ...data });
      const res = await fetch(base + path, {
        method: 'POST', redirect: 'manual', body,
        headers: { cookie: cookie(), 'content-type': 'application/x-www-form-urlencoded' },
      });
      store(res);
      return { res, text: await res.text() };
    },
  };
  return self;
}

let n = 0;
async function signup(type = 'artist', name) {
  n += 1;
  const c = client();
  const { res } = await c.post('/signup', {
    email: `user${n}@example.com`, display_name: name || `User ${n}`, account_type: type, town: 'Manchester',
    password: 'longenough', password_confirm: 'longenough', terms: '1',
  });
  assert.equal(res.status, 302, 'signup should redirect');
  const me = await c.get('/account');
  const id = Number(/href="\/u\/(\d+)"/.exec(me.text)[1]);
  return { c, id, email: `user${n}@example.com` };
}

test('public pages render', async () => {
  const c = client();
  for (const p of ['/', '/gigs', '/market', '/board', '/forum', '/directory', '/signup', '/login', '/guidelines']) {
    const { res } = await c.get(p);
    assert.equal(res.status, 200, p);
  }
  assert.equal((await c.get('/nope')).res.status, 404);
  assert.equal((await c.get('/gigs/not-a-number')).res.status, 404);
});

test('security headers are set', async () => {
  const { res } = await client().get('/');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
});

test('signup validates input and rejects duplicates', async () => {
  const c = client();
  const bad = await c.post('/signup', { email: 'nope', display_name: 'x', account_type: 'artist', password: 'short', password_confirm: 'other' });
  assert.equal(bad.res.status, 400);
  assert.match(bad.text, /valid email/);
  assert.match(bad.text, /at least 8/);
  const { email } = await signup();
  const dup = await client().post('/signup', {
    email, display_name: 'Dupe', account_type: 'fan', password: 'longenough', password_confirm: 'longenough', terms: '1',
  });
  assert.equal(dup.res.status, 400);
  assert.match(dup.text, /already exists/);
});

test('login, logout and wrong password', async () => {
  const { email } = await signup('venue');
  const c = client();
  const wrong = await c.post('/login', { email, password: 'wrongpassword' });
  assert.equal(wrong.res.status, 401);
  const ok = await c.post('/login', { email, password: 'longenough', next: '/gigs' });
  assert.equal(ok.res.headers.get('location'), '/gigs');
  assert.equal((await c.get('/account')).res.status, 200);
  await c.post('/logout');
  assert.equal((await c.get('/account')).res.status, 302);
});

test('login ignores off-site redirects', async () => {
  const { email } = await signup();
  const c = client();
  const { res } = await c.post('/login', { email, password: 'longenough', next: '//evil.example' });
  assert.equal(res.headers.get('location'), '/');
});

test('POST without CSRF token is rejected', async () => {
  const { c } = await signup();
  const { res } = await c.post('/gigs/new', { title: 'Sneaky gig' }, { csrf: false });
  assert.equal(res.status, 403);
});

test('protected pages redirect to login', async () => {
  const { res } = await client().get('/gigs/new');
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /^\/login\?next=/);
});

test('gigs: create, list, edit, ownership, delete', async () => {
  const { c } = await signup('artist', 'Gig Band');
  const date = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const created = await c.post('/gigs/new', {
    title: 'Launch <script>alert(1)</script>', venue_name: 'Test Venue', town: 'Bolton', gig_date: date,
    start_time: '19:30', price: '£5', genres: 'indie', description: 'Loud.',
  });
  assert.equal(created.res.status, 302);
  const path = created.res.headers.get('location');
  const show = await c.get(path);
  assert.match(show.text, /Launch &lt;script&gt;/, 'output must be escaped');
  assert.doesNotMatch(show.text, /<script>alert/);

  const list = await client().get('/gigs?town=Bolton');
  assert.match(list.text, /Test Venue/);

  const other = await signup();
  assert.equal((await other.c.post(`${path}/edit`, { title: 'Hijacked' })).res.status, 403);
  assert.equal((await other.c.post(`${path}/delete`)).res.status, 403);

  const bad = await c.post(`${path}/edit`, { title: 'x', venue_name: '', town: 'Nowhere', gig_date: 'soon' });
  assert.equal(bad.res.status, 400);

  assert.equal((await c.post(`${path}/delete`)).res.status, 302);
  assert.equal((await c.get(path)).res.status, 404);
});

test('market: list, filter, mark sold', async () => {
  const { c } = await signup('fan');
  const r = await c.post('/market/new', {
    kind: 'sale', category: 'Guitars', title: 'Test Strat', price: '£1,250.50', condition: 'Good', town: 'Wigan', description: 'Plays well',
  });
  assert.equal(r.res.status, 302);
  const path = r.res.headers.get('location');
  const show = await c.get(path);
  assert.match(show.text, /£1,250\.50/);
  assert.match((await client().get('/market?q=Strat&category=Guitars')).text, /Test Strat/);
  await c.post(`${path}/status`, { status: 'sold' });
  assert.doesNotMatch((await client().get('/market?q=Test+Strat')).text, />Test Strat<\/a>/);
  assert.match((await client().get('/market?q=Test+Strat&sold=1')).text, />Test Strat<\/a>/);

  const noPrice = await c.post('/market/new', { kind: 'sale', category: 'Guitars', title: 'No price', town: 'Wigan' });
  assert.equal(noPrice.res.status, 400);
});

test('connect board: post and close', async () => {
  const { c } = await signup('venue');
  const r = await c.post('/board/new', {
    kind: 'acts-wanted', title: 'Bands wanted for Fridays', town: 'Chester', body: 'Paid slots, backline provided, 30 minute sets.',
  });
  assert.equal(r.res.status, 302);
  const path = r.res.headers.get('location');
  assert.match((await client().get('/board?kind=acts-wanted')).text, /Bands wanted for Fridays/);
  await c.post(`${path}/close`);
  assert.doesNotMatch((await client().get('/board')).text, /Bands wanted for Fridays/);
});

test('forum: thread, reply, delete', async () => {
  const a = await signup('artist', 'Forum Poster');
  const b = await signup('fan', 'Forum Replier');
  const r = await a.c.post('/forum/c/general/new', { title: 'Hello North West', body: 'First post!' });
  assert.equal(r.res.status, 302);
  const path = r.res.headers.get('location');
  await b.c.post(`${path}/reply`, { body: 'Welcome aboard' });
  const thread = await client().get(path);
  assert.match(thread.text, /First post!/);
  assert.match(thread.text, /Welcome aboard/);
  assert.match((await client().get('/forum')).text, /Hello North West/);

  const replyId = [...thread.text.matchAll(/id="post-(\d+)"/g)].map((m) => m[1])[1];
  assert.equal((await a.c.post(`/forum/p/${replyId}/delete`)).res.status, 403, 'cannot delete others\' posts');
  assert.equal((await b.c.post(`/forum/p/${replyId}/delete`)).res.status, 302);
  assert.doesNotMatch((await client().get(path)).text, /Welcome aboard/);
});

test('messages: send, unread badge, poll JSON, mark read', async () => {
  const a = await signup('artist', 'Sender Band');
  const b = await signup('venue', 'Receiver Venue');
  const sent = await a.c.post(`/messages/${b.id}`, { body: 'Can we play on the 17th?' });
  assert.equal(sent.res.status, 302);

  const inbox = await b.c.get('/messages');
  assert.match(inbox.text, /Sender Band/);
  assert.match(inbox.text, /class="badge"/);

  const poll = await a.c.get(`/messages/${b.id}/poll?after=0`, { accept: 'application/json' });
  const data = JSON.parse(poll.text);
  assert.equal(data.messages.length, 1);
  assert.equal(data.messages[0].mine, true);

  await b.c.get(`/messages/${a.id}`);
  assert.doesNotMatch((await b.c.get('/messages')).text, /class="badge"/);

  const outsider = await signup();
  const peek = JSON.parse((await outsider.c.get(`/messages/${b.id}/poll?after=0`)).text);
  assert.equal(peek.messages.length, 0, 'third parties must not see the conversation');
});

test('profile edit and directory', async () => {
  const { c, id } = await signup('venue', 'Directory Venue');
  const r = await c.post('/account', {
    display_name: 'Directory Venue', account_type: 'venue', town: 'Preston', genres: 'jazz', bio: 'A jazz cellar', website: 'https://example.com', capacity: '120',
  });
  assert.equal(r.res.status, 302);
  const dir = await client().get('/directory?type=venue&town=Preston');
  assert.match(dir.text, /Directory Venue/);
  assert.match((await client().get(`/u/${id}`)).text, /A jazz cellar/);
  const bad = await c.post('/account', { display_name: 'Directory Venue', account_type: 'venue', website: 'javascript:alert(1)' });
  assert.equal(bad.res.status, 400);
});

test('account deletion removes the user', async () => {
  const { c, id, email } = await signup();
  await c.post('/account/delete', { password: 'longenough' });
  assert.equal((await client().get(`/u/${id}`)).res.status, 404);
  assert.equal((await client().post('/login', { email, password: 'longenough' })).res.status, 401);
});

test('email login and search are case-insensitive', async () => {
  const { email } = await signup('artist', 'Case Test Band');
  const c = client();
  const { res } = await c.post('/login', { email: email.toUpperCase(), password: 'longenough' });
  assert.equal(res.status, 302);
  const dup = await client().post('/signup', {
    email: email.toUpperCase(), display_name: 'Dupe', account_type: 'fan', password: 'longenough', password_confirm: 'longenough', terms: '1',
  });
  assert.equal(dup.res.status, 400);
  assert.match((await client().get('/directory?q=case+test')).text, /Case Test Band/);
});

test('search input with LIKE wildcards is treated literally', async () => {
  const { text } = await client().get('/market?q=%25&sold=1');
  assert.match(text, /Nothing matches/);
});

test('hometown: new towns listed, "Other" takes a typed town', async () => {
  const signupPage = (await client().get('/signup')).text;
  assert.match(signupPage, /<option value="Rawtenstall"/);
  assert.match(signupPage, /<option value="Crawshawbooth"/);
  assert.match(signupPage, /name="town_other"/);

  const { c, id } = await signup('artist', 'Haslingden Band');

  // "Other" with nothing typed is rejected and the box stays open.
  let r = await c.post('/account', { display_name: 'Haslingden Band', account_type: 'artist', town: 'Other', town_other: '  ' });
  assert.equal(r.res.status, 400);
  assert.match(r.text, /Type the name of your town/);
  assert.match(r.text, /id="town-other-wrap"\s*>/); // not hidden

  // A typed town is saved, shown on the profile and re-selected as "Other" on the form.
  r = await c.post('/account', { display_name: 'Haslingden Band', account_type: 'artist', town: 'Other', town_other: ' Haslingden ' });
  assert.equal(r.res.status, 302);
  assert.match((await c.get(`/u/${id}`)).text, /Haslingden/);
  const form = (await c.get('/account')).text;
  assert.match(form, /<option value="Other" selected/);
  assert.match(form, /name="town_other"[^>]*value="Haslingden"/);

  // The directory's "Other" filter finds typed-in towns; a listed town filter does not.
  assert.match((await client().get('/directory?town=Other')).text, /Haslingden Band/);
  assert.doesNotMatch((await client().get('/directory?town=Manchester')).text, /Haslingden Band/);

  // Typing a listed town uses the listed spelling.
  r = await c.post('/account', { display_name: 'Haslingden Band', account_type: 'artist', town: 'Other', town_other: 'rawtenstall' });
  assert.equal(r.res.status, 302);
  assert.match((await c.get('/account')).text, /<option value="Rawtenstall" selected/);

  // Only listed towns or "Other" are accepted from the dropdown itself.
  r = await c.post('/account', { display_name: 'Haslingden Band', account_type: 'artist', town: 'Atlantis' });
  assert.equal(r.res.status, 400);

  // Gigs accept a typed town too.
  r = await c.post('/gigs/new', { title: 'Valley Night', venue_name: 'The Mill', town: 'Other', town_other: 'Bacup', gig_date: '2099-01-01' });
  assert.equal(r.res.status, 302);
  assert.match((await c.get('/gigs?town=Other')).text, /Valley Night/);
});
