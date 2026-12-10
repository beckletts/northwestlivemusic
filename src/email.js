'use strict';

/**
 * Sends email through Resend or Brevo, whichever has an API key set:
 *   RESEND_API_KEY  (needs a domain you own, verified in Resend)
 *   BREVO_API_KEY   (can send from a single verified address, e.g. a Gmail)
 *   EMAIL_FROM      e.g. "North West Live Music <hello@yourdomain.co.uk>"
 * With no key, emails are logged (in development) and nothing is sent.
 * Never throws: a failed email must not break the page that triggered it.
 */

/** Emails "sent" while NODE_ENV=test, for the test suite to inspect. */
const outbox = [];

function parseFrom(from) {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
  return m ? { name: m[1].replace(/^"|"$/g, ''), email: m[2] } : { name: 'North West Live Music', email: from.trim() };
}

// Keys pasted into a dashboard often pick up a stray space or line break.
const env = (name) => String(process.env[name] || '').trim();

function provider() {
  if (env('RESEND_API_KEY')) return 'resend';
  if (env('BREVO_API_KEY')) return 'brevo';
  return null;
}

const isConfigured = () => Boolean(provider() && env('EMAIL_FROM'));

/**
 * html is optional (built from text when missing). unsubscribe, if given, is a URL that
 * turns this kind of email off; it is sent as a one-click List-Unsubscribe header.
 */
async function sendEmail({ to, subject, text, html: givenHtml, unsubscribe }) {
  if (process.env.NODE_ENV === 'test') {
    outbox.push({ to, subject, text, html: givenHtml, unsubscribe });
    return true;
  }
  const from = env('EMAIL_FROM');
  if (!isConfigured()) {
    if (process.env.NODE_ENV !== 'production') console.log(`[email not configured] To: ${to}\nSubject: ${subject}\n\n${text}\n`);
    else console.warn(`Email not sent (set ${from ? 'RESEND_API_KEY or BREVO_API_KEY' : 'EMAIL_FROM'}): ${subject}`);
    return false;
  }
  const html = givenHtml || `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#222">${
    text.split('\n').map((line) => escapeHtml(line).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')).join('<br>')
  }</div>`;
  let url;
  let headers;
  let body;
  if (provider() === 'resend') {
    url = 'https://api.resend.com/emails';
    headers = { Authorization: `Bearer ${env('RESEND_API_KEY')}` };
    body = { from, to: [to], subject, text, html };
    if (unsubscribe) body.headers = unsubscribeHeaders(unsubscribe);
  } else {
    url = 'https://api.brevo.com/v3/smtp/email';
    headers = { 'api-key': env('BREVO_API_KEY') };
    body = { sender: parseFrom(from), to: [{ email: to }], subject, textContent: text, htmlContent: html };
    if (unsubscribe) body.headers = unsubscribeHeaders(unsubscribe);
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      let hint = '';
      if (res.status === 401 && provider() === 'brevo' && env('BREVO_API_KEY').startsWith('xsmtpsib-')) {
        hint = ' BREVO_API_KEY is an SMTP key; create an API key (starts xkeysib-) under SMTP & API > API Keys.';
      }
      console.error(`Email to provider failed (${res.status}): ${(await res.text()).slice(0, 300)}${hint}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Email send error:', err.message);
    return false;
  }
}

// Lets Gmail, Apple Mail etc. show their own "Unsubscribe" button, which POSTs to the URL.
const unsubscribeHeaders = (url) => ({ 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Absolute site URL for links in emails. */
function siteUrl(req) {
  const fromEnv = process.env.SITE_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

module.exports = { sendEmail, isConfigured, siteUrl, outbox, escapeHtml };
