'use strict';

/**
 * Bot protection for sign-up and password reset.
 *  - A honeypot field humans never see (always on).
 *  - Cloudflare Turnstile, when TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set.
 */

const HONEYPOT = 'company_website';
const turnstileSiteKey = () => (process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY ? process.env.TURNSTILE_SITE_KEY : '');

/** Returns an error message, or null when the request looks human. */
async function checkHuman(req) {
  if (String(req.body[HONEYPOT] || '').trim()) return 'Something went wrong. Please try again.';
  if (!turnstileSiteKey()) return null;
  const token = String(req.body['cf-turnstile-response'] || '');
  if (!token) return 'Please complete the "verify you are human" check.';
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY, response: token, remoteip: req.ip || '' }),
      signal: AbortSignal.timeout(6000),
    });
    const data = await res.json();
    return data.success ? null : 'The "verify you are human" check failed. Please try again.';
  } catch (err) {
    console.error('Turnstile check error:', err.message);
    return null; // Cloudflare unreachable: don't lock everyone out.
  }
}

module.exports = { checkHuman, turnstileSiteKey, HONEYPOT };
