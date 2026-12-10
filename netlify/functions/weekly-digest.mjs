// Sends the weekly "gigs near you" email. Runs hourly on Thursdays and Fridays (times are UTC);
// each run emails a batch of members who haven't had this week's email yet (the week starts
// Thursday 9am UK time), so a big list is worked through over several runs and a failed run
// is picked up by the next one. It doesn't run on other days so the database can sleep.
import 'pg'; // makes Netlify's dependency tracer ship the database driver
import digestModule from '../../src/digest.js';
import dbModule from '../../src/db.js';

process.env.REQUIRE_DATABASE_URL = '1';

export default async () => {
  const site = (process.env.SITE_URL || process.env.URL || 'https://northwestbands.netlify.app').replace(/\/+$/, '');
  try {
    const result = await digestModule.sendDueDigests({ site });
    if (result.due) console.log('Weekly email:', JSON.stringify(result));
  } catch (err) {
    console.error('Weekly email run failed:', err);
  } finally {
    await dbModule.close().catch(() => {});
  }
  return new Response('ok');
};

export const config = {
  schedule: '5 8-21 * * 4,5',
};
