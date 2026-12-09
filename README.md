# North West Live Music

A community website for the North West of England's live music scene: bands, venues, promoters and fans can advertise gigs, find each other, buy and sell gear, and talk on a forum.

## Features

| Area | What it does |
| --- | --- |
| **Sign up / log in** | Accounts for *Band / Artist*, *Venue*, *Promoter* or *Fan / Musician*. Editable public profile (town, genres, bio, website, venue capacity), change password, delete account. |
| **Gigs** (`/gigs`) | Post, edit and delete gigs. Search by keyword, town and date range; grouped by month. |
| **Bands & Venues** (`/directory`) | Searchable directory of artists, venues and promoters, each with a profile page listing their gigs, gear and board posts. |
| **Connect board** (`/board`) | "Acts wanted", "Looking for gigs", "Band member wanted" and "Services offered" posts. Reply privately, close when filled. |
| **Gear marketplace** (`/market`) | For sale / wanted / swap listings with category, condition, price, location and photo link. Filter, sort and mark as sold. |
| **Forum** (`/forum`) | Categories, threads, replies and pagination. |
| **Messages** (`/messages`) | Private one-to-one chat with live updates (no page reload) and unread badges. Start a chat from any profile, gig, listing or board post. |

Security basics are built in: scrypt password hashing, HTTP-only session cookies, CSRF protection on every form, a rate limit on login and signup, output escaping, a strict Content-Security-Policy, and ownership checks on every edit and delete.

## Tech

- Node.js 22+ with [Express 5](https://expressjs.com/) and [EJS](https://ejs.co/) templates
- Postgres: hosted on [Neon](https://neon.com) (free plan) for the live site. Locally an embedded Postgres starts automatically, so there is nothing to install.
- Hosted on Netlify: the Express app runs as a single Netlify Function (`netlify/functions/site.mjs`), and `/public` is served by the CDN.
- Plain CSS and a small amount of vanilla JS. There is no build step, and every page still works with JavaScript turned off.

## Getting started

```bash
npm install
npm run seed     # optional, local only: fictional demo bands, venues, gigs, gear and forum threads
npm start        # http://localhost:3000
```

Local data is kept in `data/pg/`. Demo accounts all use the password `password123`, e.g. `rustygates@example.com` (band), `amberroom@example.com` (venue), `northbound@example.com` (promoter).

Other commands:

```bash
npm run dev            # restart automatically on file changes
npm test               # integration tests (in-memory Postgres)
npm run seed -- --force  # wipe everything and reseed
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DB_DIR` | `data/pg` | Where the local embedded Postgres keeps its data (`:memory:` for none). Ignored on Netlify |
| `DATABASE_URL` | — | Postgres connection string (the live Neon database). When set, it is used instead of the local database |

## Deploying (Netlify)

Everything is configured in `netlify.toml`: Netlify publishes `/public` to its CDN and deploys `netlify/functions/site.mjs`, which serves every other URL.

The database is a free [Neon](https://neon.com) Postgres project. One-off setup:

1. In Neon, open the project and click **Connect**. Copy the connection string (the pooled one, whose host contains `-pooler`).
2. In Netlify, go to **Project configuration → Environment variables**. Add `DATABASE_URL` with that value, tick **Contains secret values**, and make sure the scopes include **Functions**.
3. Redeploy. Environment variable changes only apply to new deploys.

Tables are created automatically: on its first request, the app applies any files in `migrations/` that have not run yet, and records them in `schema_migrations`. For schema changes, add a **new** file with a later timestamp prefix, e.g. `migrations/20270115120000_add_gig_photos.sql`. Never edit a migration that has already been deployed.

Do not run `npm run seed` against the live database. It refuses to when `DATABASE_URL` is set, because the demo accounts share a known password.

## Project layout

```
server.js            local entry point
netlify/functions/   Netlify Function that runs the app
migrations/          SQL schema changes, applied automatically in order
src/app.js           Express setup, security headers, route mounting
src/db.js            Postgres access (Neon live, embedded locally) and migration runner
src/auth.js          passwords, sessions, CSRF, flash messages, rate limit
src/helpers.js       formatting and validation helpers
src/constants.js     towns, account types, categories
src/routes/          main, auth, gigs, market, board, forum, messages
views/               EJS templates
public/              CSS, JS, favicon
scripts/seed.js      demo data
test/                node:test integration tests
```

## Ideas for next steps

- Photo uploads for gear listings and profiles (they currently take an image URL)
- Email verification and password reset (needs an email provider)
- Moderation tools: report button, admin role, ban/hide content
- Calendar (.ics) export and "going" / "interested" on gigs
- Real-time chat over WebSockets (the chat currently polls every 4 seconds)
