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

- Node.js 22.13+ with [Express 5](https://expressjs.com/) and [EJS](https://ejs.co/) templates
- SQLite through Node's built-in `node:sqlite`, so there are no native modules to compile
- Plain CSS and a small amount of vanilla JS. There is no build step, and every page still works with JavaScript turned off.

## Getting started

```bash
npm install
npm run seed     # optional: fictional demo bands, venues, gigs, gear and forum threads
npm start        # http://localhost:3000
```

Demo accounts all use the password `password123`, e.g. `rustygates@example.com` (band), `amberroom@example.com` (venue), `northbound@example.com` (promoter).

Other commands:

```bash
npm run dev            # restart automatically on file changes
npm test               # integration tests (in-memory database)
npm run seed -- --force  # wipe everything and reseed
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DB_FILE` | `data/nwlm.sqlite` | SQLite database path |
| `NODE_ENV` | — | Set to `production` to mark cookies `Secure` (requires HTTPS) |

## Deploying

The app is a single Node process with a single SQLite file, so any host that runs Node and has a persistent disk will work (a small VPS, Render or Railway with a volume, Fly.io with a volume, etc.):

1. `npm ci --omit=dev`
2. Set `NODE_ENV=production`, plus `DB_FILE` pointing at the persistent disk.
3. `npm start` behind an HTTPS reverse proxy (e.g. Caddy or nginx).
4. Back up the `.sqlite` file regularly.

## Project layout

```
server.js            entry point
src/app.js           Express setup, security headers, route mounting
src/db.js            schema and forum categories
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
