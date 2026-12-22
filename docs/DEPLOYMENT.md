# Setup and Deployment Guide

> **Status:** **deployed** at [https://rostar.onrender.com/](https://rostar.onrender.com/)
> on Render's free web service (single origin) with MongoDB Atlas M0, and
> verified live (health, SPA, deep link, production cookie, login, dashboard).
> Render and Railway configs (`render.yaml`, `railway.json`) are included, and
> the Render deploys are triggered from `main`. No CI/CD pipeline or container
> image is included.

## 1. Prerequisites

- Node.js **20+** and npm.
- MongoDB **6/7/8** reachable from the server — a local `mongod`, a Docker
  container, or MongoDB Atlas.
- Ports: `4000` (API; also serves the built SPA in production) and `5173` (Vite
  dev server only).

## 2. Environment files

Copy the templates; never commit `.env`.

```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

`server/.env` (loaded from `server/.env` by `server/src/config/env.js`):

| Variable | Default / example | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | Set `production` when deployed (enables Helmet CSP and `Secure` cookies). |
| `PORT` | `4000` | Host may inject its own `PORT`. |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/roster_intelligence` | Required in production. Use the Atlas SRV string there. |
| `MONGODB_URI_TEST` | `mongodb://127.0.0.1:27017/roster_intelligence_test` | Used only by the test suite; never point at the app database. |
| `JWT_SECRET` | dev-only fallback | **Must** be a long random string (32+ chars) in production. |
| `JWT_EXPIRES_IN` | `12h` | JWT and cookie lifetime. |
| `COOKIE_NAME` | `rostar_session` | httpOnly session cookie name. |
| `CLIENT_URL` | `http://localhost:5173` | Comma-separated allowed web origins for CORS. In a single-origin deployment set it to the public URL (e.g. `https://rostar.onrender.com`). |
| `SEED_MANAGER_EMAIL` / `SEED_MANAGER_PASSWORD` | `manager@pvn.demo` / `Manager@123` | Seed login. **Override for any shared environment.** |
| `SEED_LEAD_PASSWORD` | `PodLead@123` | Password for the four seeded pod-lead accounts (`lead.alpha|bravo|charlie|delta@pvn.demo`). |
| `SEED_FORCE` | `false` | Set `true` once to wipe and rebuild the seeded collections. |
| `SEED_ON_EMPTY` | `true` | Seed the demo dataset automatically on startup when the database has no users/employees. Set `false` to disable. |
| `SEED_REPAIR_ACCOUNTS` | `true` | Recreate missing configured demo login accounts on startup; existing accounts and passwords are not changed. |

`client/.env`:

| Variable | Value | Notes |
| --- | --- | --- |
| `VITE_API_URL` | `/api` | Leave as `/api` for the Vite proxy (dev) and single-origin production build. Point to an absolute API URL only for a split client/API deployment (then the API's `CLIENT_URL` must match the client origin). |

## 3. Local development

```bash
npm run install:all      # installs root, server and client dependencies
# start MongoDB locally (or point MONGODB_URI at Atlas)
npm run seed             # idempotent demo dataset (current + next month)
npm run dev              # API on :4000 + Vite on :5173 (proxies /api → :4000)
```

Open `http://localhost:5173`, sign in with a demo account:

| Role | Email | Password |
| --- | --- | --- |
| Manager | `manager@pvn.demo` | `Manager@123` |
| Pod lead (Alpha) | `lead.alpha@pvn.demo` | `PodLead@123` |
| Pod lead (Bravo / Charlie / Delta) | `lead.bravo@…`, `lead.charlie@…`, `lead.delta@pvn.demo` | `PodLead@123` |

Seed notes:

- The dataset is date-relative: it builds the **current month** (published v1)
  and the **next month** (validated draft v1) around the date the seed runs.
  Re-run `npm run seed` if the database is more than a month old.
- The seed is idempotent: if data already exists it exits without duplicating.
  Use `SEED_FORCE=true npm run seed` (PowerShell: `$env:SEED_FORCE="true"; npm run seed`)
  or `npm run seed -- --force` on a fresh database to rebuild.
- If `SEED_MANAGER_EMAIL` / `SEED_MANAGER_PASSWORD` / `SEED_LEAD_PASSWORD` are
  changed, update the env consistently and re-seed on a fresh database.
- `SEED_ON_EMPTY` (default `true`): when the API starts against a completely
  empty database (no users and no employees), it runs the seed automatically
  before listening, so a newly deployed Render/Atlas app has working logins
  immediately. It does not touch a database that already has data; use
  `npm run seed -- --force` to rebuild an existing/seeded database.
- `SEED_REPAIR_ACCOUNTS` (default `true`): on boot, recreates any configured
  demo manager/pod-lead login accounts that are missing from a non-empty
  database. Existing accounts and their passwords are never overwritten.

## 4. Tests and build

```bash
npm test             # server: 83 Vitest + Supertest tests (requires MongoDB)
npm run test:client  # client: 4 format/date helper tests
npm run build        # Vite production build → client/dist
```

## 5. Production deployment (single origin — Render / Railway)

The Express server serves `client/dist` and falls back to `index.html` for
non-`/api` routes (`server/src/app.js`), so the SPA and API share one origin and
the httpOnly cookie works without cross-site configuration. **No application
code changes are needed** — Render and Railway both run the existing `npm start`
process.

> **Why not MongoDB on the host?** Local `mongod` only lives on your machine.
> Hosted platforms need a reachable cloud database, so use **MongoDB Atlas**
> (free M0 tier is enough for this app) or another managed MongoDB. The web
> service itself is stateless; all seeded data and rosters live in Atlas.

### 5.1 Database: MongoDB Atlas

1. Create a free account at <https://www.mongodb.com/cloud/atlas> and create an
   **M0** cluster (pick a region close to the web service, e.g. Singapore/Mumbai).
2. **Database Access** → add a database user with read/write access
   (username + password; avoid URL-unsafe characters or URL-encode them).
3. **Network Access** → allow `0.0.0.0/0` for the demo (Render/Railway egress
   IPs vary; tighten this once you have fixed egress IPs or use VPC peering).
4. **Connect → Drivers** → copy the connection string and add the database name:
   `mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/roster_intelligence?retryWrites=true&w=majority`

   If the SRV form fails on your machine with `querySrv ECONNREFUSED` /
   `ENOTFOUND`, use Atlas's **standard connection string** instead — it lists
   the shard hosts directly and works everywhere (see also §5.6 troubleshooting):

   `mongodb://USER:PASSWORD@host-a:27017,host-b:27017,host-c:27017/roster_intelligence?ssl=true&replicaSet=<rs-name>&authSource=admin&retryWrites=true&w=majority`

### 5.2 Seed the hosted database (once, from your machine)

The API also auto-seeds a completely empty database on startup by default
(`SEED_ON_EMPTY=true`), including the Render/Railway service. If the database
already contains stale data or user accounts with older credentials, force a
rebuild with the command below. The seed is date-relative (current month
published v1 + next month validated draft v1); the data persists in Atlas for
the deployed app.

```powershell
# PowerShell
$env:MONGODB_URI = "mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/roster_intelligence?retryWrites=true&w=majority"
npm run seed -- --force
```

```bash
# bash / Git Bash
MONGODB_URI="mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/roster_intelligence?retryWrites=true&w=majority" npm run seed -- --force
```

If months roll over before you share the app, run the same command again to
rebuild the current/next-month rosters. (Seeded passwords come from
`SEED_MANAGER_PASSWORD` / `SEED_LEAD_PASSWORD` in `server/.env` or your shell.)

### 5.3 Option A — Render (recommended, free tier available)

**Blueprint (uses `render.yaml`):**

1. Push this repo to GitHub (already done).
2. Render Dashboard → **New → Blueprint** → pick the repository → Render reads
   `render.yaml` (`rostar` web service, free plan, build
   `npm run install:all && npm run build`, start `npm start`, health check
   `/api/health`).
3. Fill the prompted variables:
   - `MONGODB_URI` — the Atlas connection string from §5.1 (with
     `/roster_intelligence` in it). If you leave it blank, the deploy builds
     but crashes at start with `connect ECONNREFUSED 127.0.0.1:27017`; you can
     add it later under the service's **Environment** tab → **Add Environment
     Variable** → Save Changes (this triggers a redeploy).
   - `CLIENT_URL` — the public URL Render gives the service, e.g.
     `https://rostar.onrender.com` (you can save the blueprint first and add
     this once the URL is known; same-origin requests work regardless).
   - `SEED_*` — optional; leave blank to use the documented demo credentials,
     or set your own.
   - `JWT_SECRET` is generated by Render (`generateValue: true`). If you created
     the service manually, generate a random 32+ character value yourself.
4. Deploy, wait for the health check to pass, open the public URL and sign in.

**Required environment variables in the Render dashboard (double-check these):**

| Key | Example value |
| --- | --- |
| `NODE_ENV` | `production` |
| `MONGODB_URI` | `mongodb+srv://USER:PASS@cluster0.xxxxx.mongodb.net/roster_intelligence?retryWrites=true&w=majority` (or the standard `mongodb://host-a,host-b,host-c/...` form) |
| `JWT_SECRET` | 32+ random characters |
| `CLIENT_URL` | `https://<your-service>.onrender.com` |

In production the server refuses to start if `MONGODB_URI` is missing or
`JWT_SECRET` is unset/short, and prints a clear `Missing required environment
variable: ...` message instead of trying a local database.

**Manual setup instead of the blueprint:** New → Web Service → repo →
Runtime **Node** → Build Command `npm run install:all && npm run build` → Start
Command `npm start` → Health Check Path `/api/health` → add the same env vars
(`NODE_ENV=production` included).

### 5.4 Option B — Railway

1. Push this repo to GitHub, then Railway → **New Project → Deploy from GitHub
   repo**. Railway reads `railway.json` (Nixpacks build
   `npm run install:all && npm run build`, start `npm start`, health check
   `/api/health`).
2. **Variables** → add the same values as above: `NODE_ENV=production`,
   `MONGODB_URI`, `JWT_SECRET` (long random string), `CLIENT_URL` (the generated
   Railway domain, e.g. `https://rostar-production.up.railway.app`), optional
   `SEED_*`.
3. **Settings → Networking → Generate Domain**, then open it and sign in.

### 5.5 Production environment variables (either platform)

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` (enables Helmet CSP and `Secure` cookies) |
| `MONGODB_URI` | Atlas SRV string with database `roster_intelligence` |
| `JWT_SECRET` | Long random string (32+ chars) |
| `JWT_EXPIRES_IN` | `12h` (optional) |
| `CLIENT_URL` | Public URL of the service, e.g. `https://rostar.onrender.com` |
| `SEED_MANAGER_EMAIL` / `SEED_MANAGER_PASSWORD` / `SEED_LEAD_PASSWORD` | Optional; only if you want non-default seeded logins |
| `PORT` | Usually injected by the platform; defaults to `4000` |

`SEED_FORCE` is only needed for re-seeding and should stay unset in production.

### 5.6 Platform notes

- **Free-tier sleeping:** Render's free web service spins down after ~15
  minutes of inactivity; the first request afterwards can take 30–60 seconds.
  Open the URL once before a demo/interview, or use a paid instance.
- **TLS:** both platforms terminate HTTPS for you. In `NODE_ENV=production` the
  session cookie is `Secure`, so plain HTTP would not keep a login session —
  always use the HTTPS URL. `trust proxy` is already set for the platform proxy.
- **Health check:** `GET /api/health` returns `{"status":"ok","time":"…"}`.
- **Release task / re-seed:** free tiers don't include shell access; re-run the
  local seed command from §5.2 whenever the dataset month should advance. On
  paid plans you can run `npm run seed -- --force` in a pre-deploy command or
  shell.
- **Credentials:** change the seeded passwords via **Settings → User accounts**
  (or create new accounts and disable the seeded ones) before sharing widely.
- **Build/start used by both platforms:** `npm run install:all && npm run build`
  and `npm start`; Node 20+ (from `engines` in `package.json`).
- **Build-time dev dependencies:** hosting platforms set `NODE_ENV=production`
  during builds, which makes plain `npm install` skip devDependencies. `npm run
  install:all` therefore installs the client with `--include=dev` so Vite (a
  devDependency) is available for `npm run build`.

### 5.7 Deploy troubleshooting

| Symptom in logs | Cause & fix |
| --- | --- |
| Build passes, start fails: `[api] Failed to start: connect ECONNREFUSED 127.0.0.1:27017` | `MONGODB_URI` is not set (or is blank) on the host, so the server fell back to the local-dev default. Add `MONGODB_URI` under the service's **Environment** tab with the full Atlas string **including `/roster_intelligence`**, then let it redeploy. In production the app now fails fast with `Missing required environment variable: MONGODB_URI` when it is absent. |
| `sh: 1: vite: not found` during build | The client devDependencies weren't installed (production builds skip them). Already fixed in `install:all` via `--include=dev`; make sure the host builds the latest `main`. |
| Build passes, start fails: `bad auth : authentication failed` | Wrong Atlas username/password in `MONGODB_URI`, password still contains `< >`, or the password has special characters. Edit the database user with an alphanumeric password and update the env var. |
| Start fails: `Server selection timed out` / `ECONNREFUSED` on Atlas hosts | Atlas **Network Access** doesn't allow the host's IP — add `0.0.0.0/0` (demo) and wait a minute. |
| `querySrv ECONNREFUSED` / `ENOTFOUND` | DNS blocks SRV lookups. Use Atlas's **standard** connection string (`mongodb://host-a:27017,host-b:27017,host-c:27017/...?ssl=true&replicaSet=...&authSource=admin`). |
| Site loads but sign-in never sticks | You're on the plain `http://` URL, or the `Secure` cookie is blocked. Always use the `https://` URL. |
| Login says network/CORS error | `CLIENT_URL` doesn't match the browser origin. Set it to the exact `https://<service>.onrender.com` URL. |

### 5.8 Option C — any VM with Nginx

```nginx
server {
  listen 443 ssl;
  server_name roster.example.com;
  # ssl_certificate ...;
  location / {
    proxy_pass http://127.0.0.1:4000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

## 6. Split-origin deployment (optional)

If the SPA is hosted on a static CDN and the API elsewhere:

- Build the client with `VITE_API_URL=https://api.example.com/api`.
- Set the API's `CLIENT_URL` to the exact client origin (comma-separated for
  multiple), so credentialed CORS allows it.
- The client fetch wrapper uses `credentials: 'include'`; the session cookie is
  `SameSite=Lax`, so the client and API should be same-site (subdomains of the
  same registrable domain) over HTTPS. A different-site split (e.g. a Vercel
  SPA calling a Render API) will not send the cookie without changing the cookie
  to `SameSite=None; Secure`.

## 7. Operations notes

- **Login rate limit:** 30 attempts per 15 minutes per IP (disabled in tests).
- **Audit trail:** every operational mutation writes an `AuditLog` entry
  (visible under Reports → Audit trail for managers).
- **Backups:** back up the MongoDB database; published rosters are immutable
  snapshots, so point-in-time restores preserve published history.
- **Helmet/CSP:** CSP is enabled in production; all assets are served from the
  same origin, and no external fonts/scripts are referenced.
- **No secrets in the repo:** `.gitignore` excludes `server/.env`, `client/.env`,
  `node_modules`, `client/dist` and logs.

## 8. Deployment checklist

- [x] `npm run build` succeeds and `npm start` serves the SPA + API on one port
- [x] `GET /api/health` returns 200
- [x] Production mode (`NODE_ENV=production`) verified locally — Helmet CSP,
      `Secure` session cookie, login and SPA all work
- [x] `.env.example` files cover every variable used by the code
- [x] Secrets are read from environment variables (no hardcoded connection strings)
- [x] Seed is idempotent and credentials are env-driven
- [x] Production cookie/CORS/Helmet settings exist in code
- [x] Render Blueprint (`render.yaml`) and Railway config (`railway.json`) committed
- [x] MongoDB Atlas cluster created and seeded (`roster_intelligence`)
- [x] Actual hosting provisioned and deployed — Render free web service,
      [https://rostar.onrender.com/](https://rostar.onrender.com/)
- [x] Live HTTPS URL verified (health 200, SPA deep links, login, dashboard data)
- [ ] Uptime monitoring — **not set up** (free tier sleeps after ~15 min idle)
- [ ] Rotated production credentials and backup schedule — **operator task** (Atlas password was shared in chat during setup; rotate it in Atlas → Database Access and update `MONGODB_URI` in Render → Environment)
