'use strict';

process.env.DB_DIR = ':memory:';
process.env.NODE_ENV = 'test';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { close } = require('../src/db');
const { outbox } = require('../src/email');
const fs = require('node:fs');
const path = require('node:path');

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
    /** Multipart POST. files: { field: [[filename, Buffer], ...] } */
    async upload(path, data = {}, files = {}, { csrf = true } = {}) {
      if (!jar.has('nwlm_csrf')) await self.get('/');
      const form = new FormData();
      if (csrf) form.append('_csrf', decodeURIComponent(jar.get('nwlm_csrf')));
      for (const [k, v] of Object.entries(data)) for (const one of [].concat(v)) form.append(k, one);
      for (const [k, list] of Object.entries(files)) for (const [name, buf] of list) form.append(k, new Blob([buf]), name);
      const res = await fetch(base + path, { method: 'POST', redirect: 'manual', body: form, headers: { cookie: cookie() } });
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

const futureDate = () => new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);

test('forgotten password: email link resets the password once', async () => {
  const { c, email } = await signup('fan', 'Forgetful Fan');
  outbox.length = 0;
  const anon = client();

  let r = await anon.post('/forgot', { email: email.toUpperCase() });
  assert.equal(r.res.status, 200);
  assert.match(r.text, /Check your email/);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, email);
  const token = /\/reset\/([a-f0-9]{64})/.exec(outbox[0].text)[1];

  // Unknown addresses get the same page but no email.
  r = await anon.post('/forgot', { email: 'nobody@example.com' });
  assert.match(r.text, /Check your email/);
  assert.equal(outbox.length, 1);

  assert.equal((await anon.get(`/reset/${token}`)).res.status, 200);
  r = await anon.post(`/reset/${token}`, { password: 'brandnewpass', password_confirm: 'different1' });
  assert.equal(r.res.status, 400);
  r = await anon.post(`/reset/${token}`, { password: 'brandnewpass', password_confirm: 'brandnewpass' });
  assert.equal(r.res.status, 302);
  assert.equal((await anon.get('/account')).res.status, 200, 'logged in after reset');
  assert.equal((await c.get('/account')).res.status, 302, 'other sessions are logged out');

  assert.equal((await anon.get(`/reset/${token}`)).res.status, 400, 'link works only once');
  assert.equal((await anon.get(`/reset/${'0'.repeat(64)}`)).res.status, 400);
  assert.equal((await client().post('/login', { email, password: 'brandnewpass' })).res.status, 302);
  assert.equal((await client().post('/login', { email, password: 'longenough' })).res.status, 401);
});

test('honeypot field blocks bot sign-ups', async () => {
  const r = await client().post('/signup', {
    email: 'bot@example.com', display_name: 'Bot', account_type: 'fan', town: '',
    password: 'longenough', password_confirm: 'longenough', terms: '1', company_website: 'http://spam.example',
  });
  assert.equal(r.res.status, 400);
  assert.equal((await client().post('/login', { email: 'bot@example.com', password: 'longenough' })).res.status, 401);
});

test('message emails: first unread message only, and can be turned off', async () => {
  const a = await signup('artist', 'Chatty Band');
  const b = await signup('venue', 'Quiet Venue');
  outbox.length = 0;
  await a.c.post(`/messages/${b.id}`, { body: 'Hi, any dates in March?' });
  await a.c.post(`/messages/${b.id}`, { body: 'Also April.' });
  assert.equal(outbox.length, 1, 'one email for a burst of messages');
  assert.equal(outbox[0].to, b.email);
  assert.match(outbox[0].subject, /Chatty Band/);
  assert.match(outbox[0].text, /any dates in March/);

  await b.c.get(`/messages/${a.id}`); // reads them
  await a.c.post(`/messages/${b.id}`, { body: 'Following up!' });
  assert.equal(outbox.length, 2, 'emails again once the earlier ones were read');

  await b.c.get(`/messages/${a.id}`);
  const off = await b.c.post('/account', { display_name: 'Quiet Venue', account_type: 'venue', town: '' });
  assert.equal(off.res.status, 302);
  assert.doesNotMatch((await b.c.get('/account')).text, /name="email_notifications" value="1" checked/);
  await a.c.post(`/messages/${b.id}`, { body: 'Hello?' });
  assert.equal(outbox.length, 2, 'no email when turned off');
});

test('reports, admin review, remove, ban and unban', async () => {
  const admin = await signup('fan', 'Site Admin');
  process.env.ADMIN_EMAILS = `someone@else.com, ${admin.email.toUpperCase()}`;
  try {
    const owner = await signup('promoter', 'Dodgy Promoter');
    const reporter = await signup('fan', 'Watchful Fan');
    const gigPath = (await owner.c.post('/gigs/new', { title: 'Totally Real Gig', venue_name: 'Nowhere', town: 'Bury', gig_date: futureDate() }))
      .res.headers.get('location');
    const gigId = gigPath.split('/').pop();

    // Reporting
    assert.match((await reporter.c.get(gigPath)).text, /href="\/report\?type=gig&amp;id=\d+"/);
    assert.doesNotMatch((await owner.c.get(gigPath)).text, /\/report\?type=gig/, 'no report link on your own post');
    assert.equal((await reporter.c.get(`/report?type=gig&id=${gigId}`)).res.status, 200);
    assert.equal((await reporter.c.get('/report?type=nope&id=1')).res.status, 404);
    assert.equal((await owner.c.get(`/report?type=gig&id=${gigId}`)).res.status, 400);
    assert.equal((await reporter.c.post('/report', { type: 'gig', id: gigId })).res.status, 400, 'reason required');
    outbox.length = 0;
    let r = await reporter.c.post('/report', { type: 'gig', id: gigId, reason: 'scam', details: 'Venue does not exist' });
    assert.equal(r.res.status, 302);
    assert.deepEqual(outbox.map((m) => m.to).sort(), [admin.email.toUpperCase(), 'someone@else.com'], 'each admin is emailed');
    await reporter.c.post('/report', { type: 'gig', id: gigId, reason: 'spam' }); // duplicate is ignored
    assert.equal(outbox.length, 2);

    // Only admins see the admin pages
    assert.equal((await reporter.c.get('/admin')).res.status, 403);
    assert.equal((await client().get('/admin')).res.status, 302);
    assert.equal((await reporter.c.post('/admin/remove', { type: 'gig', id: gigId })).res.status, 403);
    let page = await admin.c.get('/admin');
    assert.equal(page.res.status, 200);
    assert.match(page.text, /Totally Real Gig/);
    assert.match(page.text, /Venue does not exist/);
    assert.match((await admin.c.get('/')).text, /href="\/admin"/, 'admin link in menu');

    // Dismiss, then report again and remove
    await admin.c.post('/admin/reports/dismiss', { type: 'gig', id: gigId });
    assert.doesNotMatch((await admin.c.get('/admin')).text, /Totally Real Gig/);
    await reporter.c.post('/report', { type: 'gig', id: gigId, reason: 'scam' });
    r = await admin.c.post('/admin/remove', { type: 'gig', id: gigId, back: 'admin' });
    assert.equal(r.res.status, 302);
    assert.equal((await client().get(gigPath)).res.status, 404);
    page = await admin.c.get('/admin');
    assert.doesNotMatch(page.text, /Totally Real Gig/);
    assert.match(page.text, /resolved/);

    // Ban: logged out, cannot log in, hidden from the public
    await owner.c.post('/market/new', { kind: 'sale', category: 'Guitars', title: 'Suspicious Strat', price: '50', town: 'Bury' });
    assert.match((await client().get('/market?q=Suspicious')).text, /Suspicious Strat/);
    assert.equal((await reporter.c.post(`/admin/users/${owner.id}/ban`)).res.status, 403);
    r = await admin.c.post(`/admin/users/${owner.id}/ban`, { purge: '1' });
    assert.equal(r.res.status, 302);
    assert.equal((await owner.c.get('/account')).res.status, 302, 'banned member is logged out');
    r = await client().post('/login', { email: owner.email, password: 'longenough' });
    assert.equal(r.res.status, 403);
    assert.match(r.text, /suspended/);
    assert.equal((await client().get(`/u/${owner.id}`)).res.status, 404);
    assert.equal((await admin.c.get(`/u/${owner.id}`)).res.status, 200);
    assert.doesNotMatch((await client().get('/market?q=Suspicious')).text, /Suspicious Strat/, 'purge removed their listing');
    outbox.length = 0;
    await client().post('/forgot', { email: owner.email });
    assert.equal(outbox.length, 0, 'banned members cannot reset their password');

    // Admins cannot be banned
    await admin.c.post(`/admin/users/${admin.id}/ban`);
    assert.equal((await admin.c.get('/account')).res.status, 200);

    // Members list and unban
    assert.match((await admin.c.get('/admin/users?banned=1')).text, /Dodgy Promoter/);
    await admin.c.post(`/admin/users/${owner.id}/unban`, { back: 'users' });
    assert.equal((await client().post('/login', { email: owner.email, password: 'longenough' })).res.status, 302);

    // Report a member and a forum post
    assert.equal((await reporter.c.post('/report', { type: 'user', id: owner.id, reason: 'abuse' })).res.status, 302);
    assert.match((await admin.c.get('/admin')).text, /Dodgy Promoter/);
  } finally {
    delete process.env.ADMIN_EMAILS;
  }
});

test('analytics: counts real visits only, stats are admin-only', async () => {
  const browser = { 'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605.1.15' };
  const visitor = client();
  await visitor.get('/', { ...browser, referer: 'https://www.facebook.com/groups/nwmusic' });
  await visitor.get('/gigs', { ...browser, referer: 'http://127.0.0.1/' });
  await client().get('/', { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)', referer: 'https://bot-referrer.example/' });
  await client().get('/wp-login.php', { ...browser, referer: 'https://junk-referrer.example/' });

  const admin = await signup('fan', 'Stats Admin');
  process.env.ADMIN_EMAILS = admin.email;
  try {
    assert.equal((await visitor.get('/admin/stats')).res.status, 302);
    const someone = await signup();
    assert.equal((await someone.c.get('/admin/stats')).res.status, 403);

    for (const range of ['7', '30', '90', 'nonsense']) {
      const page = await admin.c.get(`/admin/stats?range=${range}`);
      assert.equal(page.res.status, 200, range);
      assert.match(page.text, /Visitors per day/);
      assert.match(page.text, /<svg viewBox/);
      assert.match(page.text, /facebook\.com/, 'external referrer recorded without www.');
      assert.doesNotMatch(page.text, /bot-referrer\.example/, 'bots are ignored');
      assert.doesNotMatch(page.text, /junk-referrer\.example/, 'unknown paths are ignored');
      assert.doesNotMatch(page.text, /<td>127\.0\.0\.1<\/td>/, 'own site is not a referrer');
    }
    // Most-viewed lists name the item.
    const gig = (await admin.c.post('/gigs/new', { title: 'Popular Night', venue_name: 'Band on the Wall', town: 'Manchester', gig_date: futureDate() }))
      .res.headers.get('location');
    await client().get(gig, browser);
    assert.match((await admin.c.get('/admin/stats')).text, /Popular Night/);
  } finally {
    delete process.env.ADMIN_EMAILS;
  }
});

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));
const imgKeys = (html) => [...new Set([...html.matchAll(/\/img\/([a-f0-9]{24}\.(?:jpg|png|webp))/g)].map((m) => m[1]))];
const listing = (extra = {}) => ({ kind: 'sale', category: 'Guitars', title: 'Fender Telecaster', price: '450', town: 'Wigan', ...extra });

test('gear photos: upload, clean metadata, serve, remove, limit, delete', async () => {
  const { c } = await signup('fan', 'Photo Seller');
  const jpg = fixture('gps.jpg');
  let r = await c.upload('/market/new', listing(), { photos: [['tele.jpg', jpg], ['back.png', fixture('meta.png')]] });
  assert.equal(r.res.status, 302);
  const itemPath = r.res.headers.get('location');
  let page = await c.get(itemPath);
  let keys = imgKeys(page.text);
  assert.equal(keys.length, 2, 'both photos shown');
  assert.match(page.text, /data-gallery/);

  const img = await client().get(`/img/${keys[0]}`);
  assert.equal(img.res.status, 200);
  assert.equal(img.res.headers.get('content-type'), 'image/jpeg');
  assert.match(img.res.headers.get('cache-control'), /immutable/);
  const bytes = Buffer.from(await (await fetch(`${base}/img/${keys[0]}`)).arrayBuffer());
  assert.equal(bytes[0], 0xff);
  assert.ok(!bytes.toString('latin1').includes('TestPhone'), 'camera and GPS data removed');
  assert.ok(bytes.length < jpg.length);

  // Cover photo appears in the marketplace grid and the link preview.
  assert.match((await client().get('/market?q=Telecaster')).text, new RegExp(`/img/${keys[0]}`));
  assert.match(page.text, new RegExp(`<meta property="og:image" content="http://127\\.0\\.0\\.1:\\d+/img/${keys[0]}"`));

  // Remove one, add three more: capped at 4 in total.
  r = await c.upload(`${itemPath}/edit`, { ...listing(), remove_photos: keys[1] },
    { photos: [['a.jpg', jpg], ['b.jpg', jpg], ['c.jpg', jpg], ['d.jpg', jpg]] });
  assert.equal(r.res.status, 302);
  assert.equal((await client().get(`/img/${keys[1]}`)).res.status, 404, 'removed photo is deleted');
  page = await c.get(itemPath);
  const after = imgKeys(page.text);
  assert.equal(after.length, 4);
  assert.equal(after[0], keys[0], 'existing cover stays first');
  assert.match(page.text, /some photos were not added/i);

  // Not an image
  r = await c.upload('/market/new', listing({ title: 'Mystery box', category: 'Accessories' }), { photos: [['evil.jpg', Buffer.from('<svg onload=alert(1)>')]] });
  assert.equal(r.res.status, 302);
  page = await c.get(r.res.headers.get('location'));
  assert.match(page.text, /isn&#39;t a JPEG, PNG or WebP/);
  assert.equal(imgKeys(page.text).length, 0);

  // A form error keeps nothing and asks for the photos again.
  r = await c.upload('/market/new', listing({ title: '' }), { photos: [['x.jpg', jpg]] });
  assert.equal(r.res.status, 400);
  assert.match(r.text, /choose them again/);

  // Someone else can't edit; deleting the listing deletes its photos.
  const other = await signup();
  assert.equal((await other.c.upload(`${itemPath}/edit`, listing(), { photos: [['x.jpg', jpg]] })).res.status, 403);
  assert.equal((await c.post(`${itemPath}/delete`)).res.status, 302);
  for (const k of after) assert.equal((await client().get(`/img/${k}`)).res.status, 404);

  assert.equal((await c.upload('/market/new', listing(), {}, { csrf: false })).res.status, 403, 'CSRF still checked on uploads');
  assert.equal((await client().get('/img/nothere.jpg')).res.status, 404);
  assert.equal((await client().get(`/img/${'a'.repeat(24)}.jpg`)).res.status, 404);
});

test('profile pictures and gig posters', async () => {
  const { c, id } = await signup('artist', 'Picture Band');
  let r = await c.upload('/account', { display_name: 'Picture Band', account_type: 'artist', town: 'Bolton' }, { avatar: [['me.webp', fixture('meta.webp')]] });
  assert.equal(r.res.status, 302);
  const profile = await client().get(`/u/${id}`);
  const [avatar] = imgKeys(profile.text);
  assert.match(avatar, /\.webp$/);
  assert.match(profile.text, /class="avatar avatar-xl avatar-img"/);
  assert.match(profile.text, /<meta property="og:type" content="profile">/);
  assert.match((await c.get('/')).text, new RegExp(`avatar-sm avatar-img" src="/img/${avatar}"`), 'shown in the header');

  // Replacing the picture deletes the old one.
  await c.upload('/account', { display_name: 'Picture Band', account_type: 'artist', town: 'Bolton' }, { avatar: [['new.jpg', fixture('gps.jpg')]] });
  assert.equal((await client().get(`/img/${avatar}`)).res.status, 404);

  // Gig poster, link preview and event data for Google.
  r = await c.upload('/gigs/new', { title: 'Album Launch', lineup: 'Picture Band + Support Act', venue_name: 'The Met', town: 'Bury', gig_date: futureDate(), start_time: '20:00', price: '£10' },
    { poster: [['poster.jpg', fixture('gps.jpg')]] });
  assert.equal(r.res.status, 302);
  const gigPage = await client().get(r.res.headers.get('location'));
  const [poster] = imgKeys(gigPage.text);
  assert.ok(poster);
  assert.match(gigPage.text, /class="gig-poster"/);
  assert.match(gigPage.text, new RegExp(`og:image" content="http://[^"]+/img/${poster}"`));
  assert.match(gigPage.text, /og:description" content="[^"]*The Met, Bury · £10/);
  const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(gigPage.text)[1]);
  assert.equal(ld['@type'], 'MusicEvent');
  assert.equal(ld.startDate, `${futureDate()}T20:00:00`);
  assert.deepEqual(ld.performer.map((p) => p.name), ['Picture Band', 'Support Act']);

  // Deleting the account deletes their photos.
  const keys = imgKeys((await c.get(`/u/${id}`)).text);
  await c.post('/account/delete', { password: 'longenough' });
  for (const k of [...keys, poster]) assert.equal((await client().get(`/img/${k}`)).res.status, 404);
});

test('link previews, robots.txt and sitemap', async () => {
  const home = await client().get('/');
  assert.match(home.text, /<meta property="og:image" content="http:\/\/127\.0\.0\.1:\d+\/social\.jpg">/);
  assert.match(home.text, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(home.text, /<link rel="canonical" href="http:\/\/127\.0\.0\.1:\d+\/">/);
  assert.equal((await client().get('/login')).res.headers.get('x-robots-tag'), 'noindex');
  assert.equal((await client().get('/gigs')).res.headers.get('x-robots-tag'), null);

  const robots = await client().get('/robots.txt');
  assert.match(robots.text, /Disallow: \/admin/);
  assert.match(robots.text, /Sitemap: http:\/\/127\.0\.0\.1:\d+\/sitemap\.xml/);

  const { c } = await signup('venue', 'Sitemap Venue');
  const gig = (await c.post('/gigs/new', { title: 'Mapped Gig', venue_name: 'Here', town: 'Kendal', gig_date: futureDate() })).res.headers.get('location');
  const map = await client().get('/sitemap.xml');
  assert.equal(map.res.status, 200);
  assert.match(map.res.headers.get('content-type'), /xml/);
  assert.match(map.text, new RegExp(`<loc>http://127\\.0\\.0\\.1:\\d+${gig}</loc>`));
  assert.match(map.text, /<loc>[^<]+\/u\/\d+<\/loc>/);
});

test('DJs: sign up, directory filter and "DJ wanted" posts', async () => {
  assert.match((await client().get('/signup')).text, /value="dj"/);
  const dj = await signup('dj', 'DJ Northern Soul');
  const profile = await client().get(`/u/${dj.id}`);
  assert.match(profile.text, /<p class="eyebrow">DJ<\/p>/);
  const dir = await client().get('/directory?type=dj');
  assert.match(dir.text, /DJ Northern Soul/);
  assert.doesNotMatch((await client().get('/directory?type=venue')).text, /DJ Northern Soul/);

  // A DJ's new board post defaults to "Looking for gigs"; a venue can post "DJ wanted".
  assert.match((await dj.c.get('/board/new')).text, /<option value="gig-wanted" selected/);
  const venue = await signup('venue', 'Club Venue');
  const r = await venue.c.post('/board/new', { kind: 'dj-wanted', title: 'Resident DJ for Saturdays', town: 'Preston', body: 'House and disco, 10pm till 3am, paid.' });
  assert.equal(r.res.status, 302);
  const list = await client().get('/board?kind=dj-wanted');
  assert.match(list.text, /Resident DJ for Saturdays/);
  assert.match(list.text, /pill-dj-wanted/);
  assert.match((await client().get('/')).text, /DJs/);
});

test('music links: only real share links become players', () => {
  const { parseMusicLink } = require('../src/music');
  const yt = parseMusicLink('https://youtu.be/dQw4w9WgXcQ?si=abc');
  assert.equal(yt.embed, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0');
  assert.equal(parseMusicLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10').url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(parseMusicLink('https://www.youtube.com/@SomeBand').embed, '');
  const sp = parseMusicLink('https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC?si=x');
  assert.equal(sp.embed, 'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC?theme=0');
  assert.equal(sp.height, 152);
  const sc = parseMusicLink('https://soundcloud.com/some-band/first-demo?utm=1');
  assert.equal(sc.url, 'https://soundcloud.com/some-band/first-demo');
  assert.match(sc.embed, /^https:\/\/w\.soundcloud\.com\/player\/\?url=https%3A%2F%2Fsoundcloud\.com%2Fsome-band%2Ffirst-demo&/);
  const mc = parseMusicLink('https://www.mixcloud.com/dj-someone/friday-mix/');
  assert.match(mc.embed, /feed=%2Fdj-someone%2Ffriday-mix%2F/);
  assert.equal(parseMusicLink('https://www.mixcloud.com/dj-someone/').embed, '');
  assert.match(parseMusicLink('https://music.apple.com/gb/album/some-album/123456789?i=987').embed, /^https:\/\/embed\.music\.apple\.com\/gb\/album\/some-album\/123456789\?i=987$/);
  assert.equal(parseMusicLink('https://someband.bandcamp.com/album/demo').provider, 'bandcamp');
  for (const bad of [
    'javascript:alert(1)', 'https://evil.example/watch?v=dQw4w9WgXcQ', 'https://open.spotify.com.evil.example/track/4uLU6hMCjMI75M1A2tKUQC',
    'https://youtube.com/watch?v=<script>', 'https://soundcloud.com/a/b/c/d', 'https://soundcloud.com/a/"onload=x',
    'https://open.spotify.com/track/short', 'https://user:pw@soundcloud.com/a/b', 'not a link',
  ]) assert.equal(parseMusicLink(bad), null, bad);
});

test('music links on profiles', async () => {
  const { c, id } = await signup('dj', 'Music DJ');
  const base = { display_name: 'Music DJ', account_type: 'dj', town: 'Bolton' };
  const bad = await c.post('/account', { ...base, music_1: 'https://evil.example/x' });
  assert.equal(bad.res.status, 400);
  assert.match(bad.text, /isn&#39;t a link we can show/);
  assert.match(bad.text, /value="https:\/\/evil\.example\/x"/, 'the typed link is kept so it can be fixed');
  const ok = await c.post('/account', {
    ...base, music_1: 'https://www.mixcloud.com/dj-someone/friday-mix/', music_2: 'https://youtu.be/dQw4w9WgXcQ', music_3: 'https://someband.bandcamp.com',
  });
  assert.equal(ok.res.status, 302);
  const page = (await client().get(`/u/${id}`)).text;
  assert.match(page, /Listen/);
  assert.match(page, /data-embed="https:\/\/player-widget\.mixcloud\.com\/widget\/iframe\/\?hide_cover=1&amp;autoplay=1&amp;feed=%2Fdj-someone%2Ffriday-mix%2F"/);
  assert.match(page, /data-embed="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
  assert.match(page, /Open on Bandcamp/);
  assert.doesNotMatch(page, /<iframe/, 'players load only when someone presses play');
  const account = (await c.get('/account')).text;
  assert.match(account, /value="https:\/\/youtu\.be\/dQw4w9WgXcQ"|value="https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ"/);
  const csp = (await client().get(`/u/${id}`)).res.headers.get('content-security-policy');
  assert.match(csp, /frame-src [^;]*https:\/\/www\.youtube-nocookie\.com/);
  // Clearing the fields removes the players.
  await c.post('/account', base);
  assert.doesNotMatch((await client().get(`/u/${id}`)).text, /music-card/);
});

test('privacy policy page', async () => {
  delete process.env.CONTACT_EMAIL;
  const page = await client().get('/privacy');
  assert.equal(page.res.status, 200);
  assert.match(page.text, /Privacy policy/);
  assert.match(page.text, /nwlm_sid/);
  assert.doesNotMatch(page.text, /Admin only/, 'the setup warning is for admins only');
  assert.match((await client().get('/')).text, /href="\/privacy"/);
  assert.match((await client().get('/signup')).text, /href="\/privacy"/);
  assert.match((await client().get('/sitemap.xml')).text, /\/privacy</);
  process.env.CONTACT_EMAIL = 'hello@example.com';
  assert.match((await client().get('/privacy')).text, /mailto:hello@example\.com/);
  process.env.CONTACT_EMAIL = 'bad"><script>@x.y';
  assert.doesNotMatch((await client().get('/privacy')).text, /<script>@/);
  delete process.env.CONTACT_EMAIL;
});

const inDays = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

test('follows and new-gig alerts', async () => {
  const band = await signup('artist', 'Followed Band');
  const fan = await signup('fan', 'Keen Fan');
  const quiet = await signup('fan', 'Quiet Fan');
  // Can't follow yourself; logged-out visitors are sent to log in.
  await band.c.post(`/u/${band.id}/follow`);
  assert.match((await band.c.get(`/u/${band.id}`)).text, /0 followers/);
  assert.equal((await client().post(`/u/${band.id}/follow`)).res.status, 302);

  assert.match((await fan.c.get(`/u/${band.id}`)).text, /\+ Follow/);
  assert.equal((await fan.c.post(`/u/${band.id}/follow`)).res.status, 302);
  await fan.c.post(`/u/${band.id}/follow`); // twice is harmless
  await quiet.c.post(`/u/${band.id}/follow`);
  await quiet.c.post('/account', { display_name: 'Quiet Fan', account_type: 'fan', town: 'Manchester' }); // all emails off
  const profile = await fan.c.get(`/u/${band.id}`);
  assert.match(profile.text, /2 followers/);
  assert.match(profile.text, /✓ Following/);

  outbox.length = 0;
  const gig = { title: 'Album launch', venue_name: 'The Ritz', town: 'Manchester', gig_date: inDays(5), start_time: '20:00', price: '£12' };
  await band.c.post('/gigs/new', gig);
  assert.deepEqual(outbox.map((m) => m.to), [fan.email], 'only followers with alerts on are emailed');
  assert.match(outbox[0].subject, /New gig: Album launch/);
  assert.match(outbox[0].html, /Followed Band just posted a gig/);
  const unsub = /\/unsubscribe\/([a-f0-9]{32})\?type=alerts/.exec(outbox[0].unsubscribe);
  assert.ok(unsub, 'alerts carry a one-click unsubscribe link');

  // A run of dates the same day doesn't send a second email.
  outbox.length = 0;
  await band.c.post('/gigs/new', { ...gig, title: 'Second night', gig_date: inDays(6) });
  assert.equal(outbox.length, 0);

  const following = await fan.c.get('/following');
  assert.match(following.text, /Album launch/);
  assert.match(following.text, /Second night/);
  assert.match(following.text, /Followed Band/);

  // Visiting the unsubscribe link only shows a button (link scanners mustn't unsubscribe people)...
  const page = await client().get(`/unsubscribe/${unsub[1]}?type=alerts`);
  assert.match(page.text, /Yes, unsubscribe me/);
  assert.match((await fan.c.get('/account')).text, /name="follow_alerts" value="1" checked/);
  // ...pressing it does, without needing to be logged in.
  const done = await client().post(`/unsubscribe/${unsub[1]}?type=alerts`, {}, { csrf: false });
  assert.match(done.text, /You're unsubscribed/);
  assert.doesNotMatch((await fan.c.get('/account')).text, /name="follow_alerts" value="1" checked/);
  assert.equal((await client().post('/unsubscribe/0123456789abcdef0123456789abcdef', {}, { csrf: false })).res.status, 404);

  await fan.c.post(`/u/${band.id}/unfollow`);
  assert.match((await fan.c.get(`/u/${band.id}`)).text, /1 follower\b/);
});

test('weekly gigs email', async () => {
  const { run: dbRun, get: dbGet } = require('../src/db');
  const { sendDueDigests } = require('../src/digest');
  const site = 'https://example.test';
  const reader = await signup('fan', 'Digest Reader');
  await reader.c.post('/account', { display_name: 'Digest Reader', account_type: 'fan', town: 'Other', town_other: 'Testbury', follow_alerts: '1' });
  const venue = await signup('venue', 'Testbury Arms');
  const followedAct = await signup('artist', 'Faraway Band');
  await reader.c.post(`/u/${followedAct.id}/follow`);
  await venue.c.post('/gigs/new', { title: 'Testbury folk night', venue_name: 'Testbury Arms', town: 'Other', town_other: 'Testbury', gig_date: inDays(2) });
  await venue.c.post('/gigs/new', { title: 'Testbury next month', venue_name: 'Testbury Arms', town: 'Other', town_other: 'Testbury', gig_date: inDays(30) });
  await followedAct.c.post('/gigs/new', { title: 'Faraway tour date', venue_name: 'Somewhere', town: 'Lancaster', gig_date: inDays(12) });

  // Opt-in: nothing for members who haven't asked for it.
  outbox.length = 0;
  await sendDueDigests({ site });
  assert.equal(outbox.filter((m) => m.to === reader.email).length, 0);

  // The prompt on the gigs page turns it on; it starts from next week's email.
  assert.match((await reader.c.get('/gigs')).text, /Send me the weekly email/);
  await reader.c.post('/weekly-email', {});
  assert.doesNotMatch((await reader.c.get('/gigs')).text, /Send me the weekly email/);
  await sendDueDigests({ site });
  assert.equal(outbox.filter((m) => m.to === reader.email).length, 0, 'no catch-up email straight after subscribing');

  // Next week comes round.
  await dbRun("UPDATE users SET digest_week = '' WHERE id = ?", [reader.id]);
  const result = await sendDueDigests({ site });
  assert.ok(result.sent >= 1);
  const mail = outbox.filter((m) => m.to === reader.email);
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /gigs? this week near Testbury/);
  assert.match(mail[0].text, /FROM PEOPLE YOU FOLLOW[\s\S]*Faraway tour date/);
  assert.match(mail[0].text, /THIS WEEK IN TESTBURY[\s\S]*Testbury folk night/);
  assert.doesNotMatch(mail[0].text, /Testbury next month/);
  assert.match(mail[0].html, new RegExp(`href="${site}/gigs/\\d+"`));
  assert.match(mail[0].unsubscribe, /type=digest$/);

  // Only once per week, even if the job runs again.
  await sendDueDigests({ site });
  assert.equal(outbox.filter((m) => m.to === reader.email).length, 1);

  // Mail apps' one-click unsubscribe.
  const token = /\/unsubscribe\/([a-f0-9]{32})/.exec(mail[0].unsubscribe)[1];
  const oneClick = await client().post(`/unsubscribe/${token}?type=digest`, { 'List-Unsubscribe': 'One-Click' }, { csrf: false });
  assert.equal(oneClick.res.status, 200);
  assert.equal((await dbGet('SELECT weekly_digest FROM users WHERE id = ?', [reader.id])).weekly_digest, false);

  // Sign-up checkbox.
  n += 1;
  const c = client();
  await c.post('/signup', {
    email: `user${n}@example.com`, display_name: 'Keen Signup', account_type: 'fan', town: 'Bolton',
    password: 'longenough', password_confirm: 'longenough', terms: '1', weekly_digest: '1',
  });
  assert.match((await c.get('/account')).text, /name="weekly_digest" value="1" checked/);
});
