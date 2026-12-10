'use strict';

/**
 * Emails about gigs:
 *  - new-gig alerts: when someone you follow posts a gig (at most one per person you follow per 12 hours);
 *  - the weekly "gigs near you" email, opt-in, sent from Thursday 9am UK time.
 *
 * The weekly email is sent by netlify/functions/weekly-digest.mjs, which runs every hour and
 * sends to a batch of members who haven't had this week's email yet, so a missed or
 * overloaded run catches up on the next one.
 */

const { all, get, run } = require('./db');
const { sendEmail, escapeHtml } = require('./email');
const { formatDate } = require('./helpers');

const SEND_DAY = 4; // Thursday, so the email lands in time to plan the weekend
const SEND_HOUR = 9;
const ALERT_GAP_HOURS = 12;
const MAX_ALERTS_PER_GIG = 200;

const esc = (v) => escapeHtml(String(v ?? ''));

/** UK date (YYYY-MM-DD) plus weekday (0 = Sunday) and hour. */
function ukNow(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday, hour: Number(parts.hour) };
}

function addDays(iso, days) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The current digest week: the date of the most recent Thursday 9am (UK) that has passed. */
function digestWeek(now = new Date()) {
  const uk = ukNow(now);
  let back = (uk.weekday - SEND_DAY + 7) % 7;
  if (back === 0 && uk.hour < SEND_HOUR) back = 7;
  return addDays(uk.date, -back);
}

function unsubscribeUrl(site, token, kind) {
  return `${site}/unsubscribe/${token}?type=${kind}`;
}

// ---------------------------------------------------------------- email layout

function gigLine(g, site) {
  const bits = [g.venue_name, g.town].filter(Boolean).join(', ');
  const extra = [g.start_time, g.price].filter(Boolean).join(' · ');
  return {
    text: `${formatDate(g.gig_date)}: ${g.title}, ${bits}${extra ? ` (${extra})` : ''}\n  ${site}/gigs/${g.id}`,
    html: `<tr><td style="padding:10px 0;border-top:1px solid #eee;vertical-align:top;width:92px;color:#d9480f;font-weight:700;font-size:13px">${esc(formatDate(g.gig_date).replace(/ \d{4}$/, ''))}</td>`
      + `<td style="padding:10px 0;border-top:1px solid #eee"><a href="${esc(`${site}/gigs/${g.id}`)}" style="color:#111;font-weight:700;text-decoration:none">${esc(g.title)}</a>`
      + `<div style="color:#555;font-size:14px">${esc(bits)}${extra ? ` · ${esc(extra)}` : ''}</div>`
      + `${g.poster_name ? `<div style="color:#888;font-size:13px">Posted by ${esc(g.poster_name)}</div>` : ''}</td></tr>`,
  };
}

function layout({ heading, intro, sections, footer, site }) {
  const text = [heading, '', intro, '']
    .concat(...sections.map((s) => [s.title.toUpperCase(), ...s.gigs.map((g) => gigLine(g, site).text), '']))
    .concat(footer.map((f) => f.text)).join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f4f4f5">
<div style="max-width:600px;margin:0 auto;padding:24px 16px;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:15px;line-height:1.5;color:#222">
<div style="font-weight:800;letter-spacing:.04em;font-size:13px;color:#555">NORTH WEST <span style="color:#d9480f">LIVE MUSIC</span></div>
<div style="background:#fff;border-radius:10px;padding:22px 22px 10px;margin-top:10px">
<h1 style="font-size:22px;margin:0 0 6px">${esc(heading)}</h1>
<p style="margin:0 0 14px;color:#444">${esc(intro)}</p>
${sections.map((s) => `<h2 style="font-size:16px;margin:18px 0 4px">${esc(s.title)}</h2><table role="presentation" style="width:100%;border-collapse:collapse">${s.gigs.map((g) => gigLine(g, site).html).join('')}</table>`).join('\n')}
</div>
${footer.map((f) => `<p style="font-size:13px;color:#666;margin:14px 4px 0">${f.html}</p>`).join('\n')}
</div></body></html>`;
  return { text, html };
}

// ---------------------------------------------------------------- new-gig alerts

/**
 * Emails the followers of whoever posted the gig. Followers who've had an alert about this
 * person in the last 12 hours are skipped (they'll see it on their Following page and in the
 * weekly email), so posting a run of dates doesn't flood anyone.
 */
async function alertFollowers(gig, poster, site) {
  if (gig.gig_date < ukNow().date) return 0;
  const followers = await all(`
    UPDATE follows f SET last_alert_at = now()
    FROM users u
    WHERE f.followee_id = ? AND u.id = f.follower_id
      AND u.follow_alerts AND u.banned_at IS NULL
      AND (f.last_alert_at IS NULL OR f.last_alert_at < now() - interval '${ALERT_GAP_HOURS} hours')
      AND u.id IN (SELECT follower_id FROM follows WHERE followee_id = ? ORDER BY created_at LIMIT ${MAX_ALERTS_PER_GIG})
    RETURNING u.email, u.display_name, u.email_token
  `, [poster.id, poster.id]);
  const who = poster.display_name;
  await Promise.allSettled(followers.map((f) => {
    const unsub = unsubscribeUrl(site, f.email_token, 'alerts');
    const { text, html } = layout({
      site,
      heading: `${who} just posted a gig`,
      intro: `Hi ${f.display_name}, you follow ${who} on North West Live Music.`,
      sections: [{ title: 'New gig', gigs: [gig] }],
      footer: [
        { text: `See all upcoming gigs from people you follow: ${site}/following`, html: `<a href="${esc(`${site}/following`)}">See all upcoming gigs from people you follow</a>` },
        { text: `Stop new-gig alerts: ${unsub}`, html: `You get this because you follow ${esc(who)}. <a href="${esc(unsub)}">Stop new-gig alerts</a> or change your <a href="${esc(`${site}/account`)}">email settings</a>.` },
      ],
    });
    return sendEmail({ to: f.email, subject: `New gig: ${gig.title} (${formatDate(gig.gig_date)})`, text, html, unsubscribe: unsub });
  }));
  return followers.length;
}

// ---------------------------------------------------------------- weekly email

const GIG_COLS = 'g.id, g.title, g.venue_name, g.town, g.gig_date, g.start_time, g.price, u.display_name AS poster_name';
const LIVE = 'u.banned_at IS NULL';

/** The gigs for one member's weekly email, in three sections. */
async function digestFor(user, now = new Date()) {
  const from = ukNow(now).date;
  const week = addDays(from, 7);
  const followed = await all(`
    SELECT ${GIG_COLS} FROM gigs g JOIN users u ON u.id = g.user_id
    WHERE ${LIVE} AND g.gig_date >= ? AND g.gig_date <= ?
      AND g.user_id IN (SELECT followee_id FROM follows WHERE follower_id = ?)
    ORDER BY g.gig_date, g.start_time LIMIT 12
  `, [from, addDays(from, 21), user.id]);
  const seen = followed.map((g) => g.id).concat(0);
  const local = user.town ? await all(`
    SELECT ${GIG_COLS} FROM gigs g JOIN users u ON u.id = g.user_id
    WHERE ${LIVE} AND g.gig_date >= ? AND g.gig_date <= ? AND lower(g.town) = lower(?)
      AND g.id NOT IN (${seen.map(() => '?').join(',')})
    ORDER BY g.gig_date, g.start_time LIMIT 12
  `, [from, week, user.town, ...seen]) : [];
  seen.push(...local.map((g) => g.id));
  const elsewhere = await all(`
    SELECT ${GIG_COLS} FROM gigs g JOIN users u ON u.id = g.user_id
    WHERE ${LIVE} AND g.gig_date >= ? AND g.gig_date <= ? AND g.id NOT IN (${seen.map(() => '?').join(',')})
    ORDER BY g.gig_date, g.created_at DESC LIMIT ${local.length >= 6 ? 4 : 8}
  `, [from, week, ...seen]);
  const sections = [];
  if (followed.length) sections.push({ title: 'From people you follow', gigs: followed });
  if (local.length) sections.push({ title: `This week in ${user.town}`, gigs: local });
  if (elsewhere.length) sections.push({ title: local.length || !user.town ? 'Around the North West' : `Nothing listed in ${user.town} this week, but around the North West`, gigs: elsewhere });
  return sections;
}

async function sendDigestTo(user, site, now = new Date()) {
  const sections = await digestFor(user, now);
  if (!sections.length) return false;
  const count = sections.reduce((n, s) => n + s.gigs.length, 0);
  const unsub = unsubscribeUrl(site, user.email_token, 'digest');
  const { text, html } = layout({
    site,
    heading: 'Gigs this week',
    intro: `Hi ${user.display_name}, here's what's on${user.town ? ` in and around ${user.town}` : ' in the North West'}.`,
    sections,
    footer: [
      { text: `All gigs: ${site}/gigs\nPlaying or putting one on? Post it free: ${site}/gigs/new`, html: `<a href="${esc(`${site}/gigs`)}">See all gigs</a> · Playing or putting one on? <a href="${esc(`${site}/gigs/new`)}">Post it free</a>` },
      { text: `\nYou asked for this weekly email. Unsubscribe: ${unsub}`, html: `You asked for this weekly email. <a href="${esc(unsub)}">Unsubscribe</a> or change your <a href="${esc(`${site}/account`)}">email settings</a>${user.town ? '' : `. <a href="${esc(`${site}/account`)}">Add your town</a> to see gigs near you first`}.` },
    ],
  });
  return sendEmail({ to: user.email, subject: `${count} gig${count === 1 ? '' : 's'} this week${user.town ? ` near ${user.town}` : ' in the North West'}`, text, html, unsubscribe: unsub });
}

const DIGEST_USER = 'id, email, display_name, town, email_token';

/**
 * Sends this week's email to members who are due one, a batch at a time.
 * Stops starting new sends after `budgetMs` so it fits in a scheduled function run.
 */
async function sendDueDigests({ site, now = new Date(), batch = 150, budgetMs = 20000, concurrency = 6 } = {}) {
  const started = Date.now();
  const week = digestWeek(now);
  const uk = ukNow(now);
  // Members are due when they haven't had the email for the current week. Subscribing marks
  // the current week as done, so new subscribers start with the next Thursday's email.
  const due = await all(`
    SELECT ${DIGEST_USER} FROM users
    WHERE weekly_digest AND banned_at IS NULL AND digest_week <> ?
    ORDER BY id LIMIT ${Number(batch)}
  `, [week]);
  let sent = 0;
  let skipped = 0;
  let queue = due.slice();
  const worker = async () => {
    while (queue.length && Date.now() - started < budgetMs) {
      const user = queue.shift();
      // Claim the member first so two overlapping runs can't both email them.
      const claimed = await get('UPDATE users SET digest_week = ? WHERE id = ? AND digest_week <> ? RETURNING id', [week, user.id, week]);
      if (!claimed) continue;
      try {
        if (await sendDigestTo(user, site, now)) sent += 1;
        else skipped += 1;
      } catch (err) {
        console.error('Weekly email failed:', err.message);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  queue = [];
  return { week, ukDate: uk.date, due: due.length, sent, skipped };
}

module.exports = {
  alertFollowers, digestFor, sendDigestTo, sendDueDigests, digestWeek, ukNow, DIGEST_USER,
};
