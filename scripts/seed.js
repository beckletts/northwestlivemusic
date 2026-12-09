'use strict';

/**
 * Fills an empty LOCAL database with fictional demo content so the site has something to show.
 * Run with: npm run seed   (does nothing if users already exist; use --force to wipe first)
 * Every demo account uses the password "password123", so never run this against the live site.
 */
const { get, tx, close } = require('../src/db');
const { hashPassword } = require('../src/auth');

async function main() {
  if (process.env.DATABASE_URL) {
    console.error('Refusing to seed: DATABASE_URL is set (that is the live database). Demo accounts with a shared password must not go on the live site.');
    process.exitCode = 1;
    return;
  }
  const force = process.argv.includes('--force');
  const existing = (await get('SELECT COUNT(*) AS n FROM users')).n;
  if (existing && !force) {
    console.log(`Database already has ${existing} users — skipping seed (use --force to wipe and reseed).`);
    return;
  }

  const day = (offset) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const ago = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();

  await tx(async (q) => {
    if (force) {
      for (const t of ['messages', 'forum_posts', 'forum_threads', 'listings', 'board_posts', 'gigs', 'sessions', 'users']) {
        await q.run(`DELETE FROM ${t}`);
      }
    }

    const pw = hashPassword('password123');
    const addUser = (...p) => q.get(`
      INSERT INTO users (email, password_hash, display_name, account_type, town, genres, bio, website, capacity, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `, p);
    const users = {};
    const people = [
      ['rustygates', 'The Rusty Gates', 'artist', 'Manchester', 'indie, post-punk', 'Four-piece from Levenshulme. Scratchy guitars, big choruses. Debut LP out in the spring. Happy to play anywhere with a working PA.', 0],
      ['mersey', 'Mersey Static', 'artist', 'Liverpool', 'shoegaze, dream pop', 'Wall-of-sound shoegaze from the Baltic Triangle. Bring earplugs.', 0],
      ['fellwalkers', 'Fellwalker', 'artist', 'Kendal', 'folk, americana', 'Acoustic duo — fiddle, guitar and close harmonies. Available for pubs, festivals and weddings across Cumbria and Lancashire.', 0],
      ['bassbin', 'Bassbin Collective', 'artist', 'Preston', 'drum and bass, jungle', 'DJ/MC crew running nights across Lancashire. Always after new MCs.', 0],
      ['amberroom', 'The Amber Room', 'venue', 'Manchester', 'indie, rock, alt', 'Basement venue in the Northern Quarter. In-house engineer, full backline (drums, 2x guitar amps, bass rig). Load-in via the side alley.', 220],
      ['ironworks', 'Ironworks Social', 'venue', 'Lancaster', 'folk, acoustic, singer-songwriter', 'Converted foundry bar with a cosy back room. Acoustic nights every Thursday, open mic first Sunday of the month.', 90],
      ['dockside', 'Dockside Warehouse', 'venue', 'Liverpool', 'electronic, rock, metal', 'Large warehouse space for touring acts and club nights. 24-channel desk, d&b rig.', 600],
      ['northbound', 'Northbound Promotions', 'promoter', 'Salford', 'indie, punk, garage', 'Independent promoter putting on new bands across Greater Manchester since 2015. We pay every act, every time.', 0],
      ['lakesound', 'Lakesound Events', 'promoter', 'Carlisle', 'folk, rock, tribute', 'Small festivals and touring circuit across Cumbria and the Borders.', 0],
      ['jess', 'Jess Okafor', 'fan', 'Stockport', 'soul, funk', 'Bassist and gig-goer. Always selling gear I should not have bought.', 0],
      ['tom', 'Tom Haworth', 'fan', 'Blackburn', 'metal, hardcore', 'Drummer looking for a band. Will hit things for pizza.', 0],
    ];
    for (const [i, [key, name, type, town, genres, bio, cap]] of people.entries()) {
      users[key] = (await addUser(`${key}@example.com`, pw, name, type, town, genres, bio, '', cap || null, ago(24 * (200 - i * 12)))).id;
    }

    const addGig = (...p) => q.run(`
      INSERT INTO gigs (user_id, title, lineup, venue_name, town, gig_date, start_time, price, genres, description, ticket_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, p);
    for (const [who, ...g] of [
      ['rustygates', 'The Rusty Gates — single launch', 'The Rusty Gates, Pale Harbour, Neon Kites', 'The Amber Room', 'Manchester', 3, '19:30', '£8 adv / £10 door', 'indie, post-punk', 'Launching our new single "Cold Tap" with two of our favourite local bands. Free badge for the first 50 through the door.'],
      ['amberroom', 'New Noise Tuesday', 'Four new bands TBA', 'The Amber Room', 'Manchester', 8, '20:00', 'Free', 'indie, alt', 'Our weekly free night for brand new bands. Want to play? Message us.'],
      ['mersey', 'Mersey Static + Slowburn', 'Mersey Static, Slowburn', 'Dockside Warehouse', 'Liverpool', 12, '19:00', '£12', 'shoegaze, dream pop', 'Hometown show before the European tour.'],
      ['ironworks', 'Thursday Acoustic Session', 'Fellwalker, Anna Bright', 'Ironworks Social', 'Lancaster', 5, '20:00', 'Free (hat passed round)', 'folk, acoustic', ''],
      ['bassbin', 'Bassbin: Jungle Special', 'Bassbin Collective DJs + guest MCs', 'The Vaults', 'Preston', 10, '22:00', '£6 before 11', 'drum and bass, jungle', 'All-night jungle and DnB. Strictly 18+.'],
      ['northbound', 'Northbound Presents: Garage Rock Weekender', 'The Rusty Gates, Hot Gum, The Fizz', 'Crescent Club', 'Salford', 18, '18:00', '£15 weekend', 'garage, punk', 'Two days, nine bands, one very sweaty room.'],
      ['lakesound', 'Fellside Folk Festival', 'Fellwalker, The Becks, Morris & Co', 'Market Hall', 'Carlisle', 30, '12:00', '£25 day ticket', 'folk, americana', 'Family-friendly day festival with food stalls and a real ale bar.'],
      ['fellwalkers', 'Fellwalker at the Brewery Tap', 'Fellwalker', 'The Brewery Tap', 'Kendal', 15, '20:30', 'Free', 'folk', ''],
    ]) {
      const [title, lineup, venue, town, offset, time, price, genres, desc] = g;
      await addGig(users[who], title, lineup, venue, town, day(offset), time, price, genres, desc, '');
    }

    const addBoard = (...p) => q.run('INSERT INTO board_posts (user_id, kind, title, town, genres, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', p);
    for (const [who, kind, title, town, genres, body, hrs] of [
      ['amberroom', 'acts-wanted', 'Support acts wanted for Friday nights in January', 'Manchester', 'indie, alt, rock', 'We have support slots on every Friday in January. 30 min sets, full backline provided, £50 + rider per act. Send us a link to something recorded and a recent live video.', 5],
      ['rustygates', 'gig-wanted', 'Indie four-piece looking for Liverpool / Leeds dates', 'Manchester', 'indie, post-punk', 'We draw 60-80 in Manchester and want to start playing further afield. Happy to do door splits or swap gigs with a band from your town.', 20],
      ['tom', 'member-wanted', 'Drummer available — metal / hardcore', 'Blackburn', 'metal, hardcore', 'Ten years playing, own kit and transport, can rehearse twice a week. East Lancs or Manchester based bands please.', 30],
      ['northbound', 'acts-wanted', 'Garage & punk bands for spring all-dayer', 'Salford', 'garage, punk', 'Putting together a twelve band all-dayer in April. Every band gets paid and fed. Under-the-radar bands strongly encouraged to apply.', 48],
      ['jess', 'services', 'Session bass for gigs and recording', 'Stockport', 'soul, funk, pop', 'Experienced session bassist, reads charts, has played function bands and theatre. Reasonable rates for originals bands.', 72],
    ]) await addBoard(users[who], kind, title, town, genres, body, ago(hrs));

    const addListing = (...p) => q.run(`
      INSERT INTO listings (user_id, kind, category, title, price_pence, condition, town, description, image_url, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)
    `, p);
    for (const [who, kind, cat, title, price, cond, town, desc, hrs] of [
      ['jess', 'sale', 'Basses', 'Squier Classic Vibe 60s Jazz Bass, 3-tone sunburst', 32000, 'Like new', 'Stockport', 'Barely gigged. Setup done in October with new strings. Comes with gig bag. Can meet around Stockport / South Manchester.', 3],
      ['rustygates', 'sale', 'Amps & Cabs', 'Valve combo 40W 1x12 — gigged but reliable', 42500, 'Good', 'Manchester', 'Retubed last year, a couple of tolex scuffs. Loud. Selling because the band moved to modellers.', 10],
      ['tom', 'wanted', 'Drums & Percussion', 'Wanted: 14" snare, maple or steel', 15000, '', 'Blackburn', 'Budget around £150. Can collect anywhere in Lancashire.', 20],
      ['mersey', 'sale', 'Pedals & Effects', 'Shoegaze pedal bundle: fuzz, reverb, delay', 18000, 'Good', 'Liverpool', 'Three pedals, all boxed. Will not split.', 30],
      ['dockside', 'sale', 'PA & Live Sound', '2x 15" active PA speakers with stands', 60000, 'Good', 'Liverpool', 'Ex-venue backup PA. Perfect for pub gigs. Collection only.', 50],
      ['bassbin', 'swap', 'DJ Equipment', 'Swap: 2-channel mixer for a 4-channel', null, 'Good', 'Preston', 'Looking to swap my 2-channel battle mixer for any decent 4-channel club mixer. Cash either way depending on model.', 70],
    ]) await addListing(users[who], kind, cat, title, price, cond, town, desc, ago(hrs));

    const cat = async (slug) => (await q.get('SELECT id FROM forum_categories WHERE slug = ?', [slug])).id;
    const addThread = (...p) => q.get('INSERT INTO forum_threads (category_id, user_id, title, created_at, last_post_at) VALUES (?, ?, ?, ?, ?) RETURNING id', p);
    const addPost = (...p) => q.run('INSERT INTO forum_posts (thread_id, user_id, body, created_at) VALUES (?, ?, ?, ?)', p);
    for (const [slug, title, posts] of [
      ['gig-talk', 'Best small venue in the North West?', [
        ['jess', 'Settle an argument for us — what is the best sub-200 capacity venue in the region? Sound, vibe, bar prices, all count.', 60],
        ['rustygates', 'Biased but The Amber Room. The in-house engineer actually listens to your soundcheck requests.', 55],
        ['fellwalkers', 'Ironworks Social in Lancaster for anything acoustic. You can hear a pin drop.', 40],
        ['tom', 'Anywhere that does not make me carry my kit up three flights of stairs.', 12],
      ]],
      ['venues-promoters', 'Door splits vs guarantees — what is fair in 2026?', [
        ['northbound', 'Genuinely curious what bands think is fair. We do a guarantee plus a split above break-even. Too complicated?', 30],
        ['mersey', 'Guarantee plus split is the gold standard as far as we are concerned. Transparency on the costs makes all the difference.', 25],
        ['amberroom', 'From the venue side: a clear contract up front avoids 99% of arguments on the night.', 8],
      ]],
      ['gear-talk', 'Modellers vs valve amps for small gigs', [
        ['rustygates', 'We switched to modellers direct to desk. Load-in takes five minutes now. Anyone regretting going digital?', 18],
        ['jess', 'For bass, direct to desk has been a no-brainer for years. Guitarists are just catching up 😄', 6],
      ]],
      ['collaborations', 'Anyone fancy a North West band swap scheme?', [
        ['rustygates', 'Idea: bands from different towns swap gigs — you bring us to your town, we bring you to ours. Who is in?', 4],
      ]],
    ]) {
      const first = ago(posts[0][2]);
      const last = ago(posts[posts.length - 1][2]);
      const tid = (await addThread(await cat(slug), users[posts[0][0]], title, first, last)).id;
      for (const [who, body, hrs] of posts) await addPost(tid, users[who], body, ago(hrs));
    }

    const addMsg = (...p) => q.run('INSERT INTO messages (sender_id, recipient_id, body, created_at, read_at) VALUES (?, ?, ?, ?, ?)', p);
    await addMsg(users.rustygates, users.amberroom, 'Hi! Saw your post about January support slots — we would love the 17th if it is free. Live video: (link)', ago(4), ago(3));
    await addMsg(users.amberroom, users.rustygates, 'Hey, the 17th is yours. Load in 6pm, on at 8. I will send the tech spec over.', ago(3), null);
  });

  console.log('Seeded demo data. Log in as any demo account, e.g. rustygates@example.com / password123');
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(close);
