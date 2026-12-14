## Configuration

Edit the root `config.js` file for non-secret settings such as the app name, ping interval, timeout, batch size, per-user monitor limit, and history page size. These values are included in the deployment and do not belong in Vercel Environment Variables.

Set only these private values in **Vercel → Project → Settings → Environment Variables**:

- `MONGODB_URI` — MongoDB Atlas connection string
- `JWT_SECRET` — random secret of at least 32 characters
- `ADMIN_EMAIL` — initial administrator email
- `ADMIN_PASSWORD` — initial administrator password (at least 12 characters)
- `CRON_SECRET` — separate random secret of at least 32 characters, used by the external scheduler

Vercel supplies `NODE_ENV` and `VERCEL` automatically. After changing `config.js` or environment variables, redeploy the project. Never commit real secrets or put them in `config.js`.

# TEDDY-TECH UPTIME MONITOR

Multi-user website uptime monitoring with MongoDB Atlas, user accounts, an admin dashboard and persistent ping history. This version is adapted for **Vercel Hobby**: the web app and API run as Vercel serverless functions; a separate free scheduler (for example cron-job.org) calls the protected monitoring endpoint every minute. No always-on application server is required.

## Features

- Email/password registration and login; passwords are bcrypt-hashed.
- Admin account bootstrapped from environment variables.
- Users manage their own public websites; admins can view all users and monitors.
- Protected `POST /api/cron/ping` endpoint for an external minute scheduler.
- Each completed check saves timestamp, up/down result, HTTP status, response time and error details in MongoDB.
- Per-website paginated history and 24-hour uptime/response summaries.
- Responsive dark green dashboard.
- Basic SSRF protection: HTTP(S) only, URL credentials rejected, private/reserved IP targets blocked, redirects are not followed.
- MongoDB lease prevents overlapping cron runs from processing the same batch concurrently.

## Deploy on Vercel Hobby

1. Extract this ZIP and push the contents to a GitHub repository. The repository root must contain `vercel.json`, `api/`, `src/`, `public/` and `package.json`. Do not add a catch-all rewrite to `/index.html`: it can send POST requests for `/api/auth/login` and `/api/auth/register` to the static page, producing HTTP 405. API requests are handled by `api/[...route].js`; Vercel serves `public/` assets separately.
2. Import the repository into Vercel. Use the project root (no nested root directory).
3. In Vercel → Settings → Environment Variables, add the variables below for Production (and Preview if needed).
4. Redeploy after adding or changing environment variables.
5. Open your deployed domain and sign in with the configured admin email/password.

### Vercel environment variables

| Variable | Required | Value |
|---|---|---|
| `MONGODB_URI` | Yes | MongoDB Atlas connection string |
| `JWT_SECRET` | Yes | Random secret, at least 32 characters |
| `ADMIN_EMAIL` | Yes | Your administrator email |
| `ADMIN_PASSWORD` | Yes | Strong password, at least 12 characters |
| `CRON_SECRET` | Yes | Separate random secret, at least 32 characters |
| `NODE_ENV` | Yes | `production` |
| `APP_NAME` | No | `TEDDY-TECH UPTIME MONITOR` |
| `MAX_MONITORS_PER_USER` | No | `100` |
| `HISTORY_PAGE_SIZE` | No | `50` |
| `PING_TIMEOUT_MS` | No | `4500` |
| `CRON_BATCH_SIZE` | No | `50` |

Do not put secrets in frontend variables (for example, variables prefixed with `NEXT_PUBLIC_` or `VITE_`). Never commit `.env`.

## Configure the free external scheduler

Vercel Hobby Cron does not provide an every-minute schedule. Create an account with an external scheduler such as cron-job.org and create a job with these settings:

- **URL:** `https://YOUR-VERCEL-DOMAIN/api/cron/ping`
- **Schedule:** every 1 minute
- **Request method:** `POST`
- **Custom request header:** `Authorization: Bearer YOUR_CRON_SECRET`
- **Request body:** empty

Replace `YOUR-VERCEL-DOMAIN` with your real deployment domain and `YOUR_CRON_SECRET` with the exact value stored in Vercel. Keep the scheduler secret private. The endpoint returns 401 if the header is missing or incorrect.

Test it manually from the scheduler's test feature. A successful response resembles:

```json
{
  "ok": true,
  "skipped": false,
  "checked": 12,
  "failedToRecord": 0,
  "batchLimit": 50
}
```

## Important capacity and timing notes

- The external scheduler initiates checks once per minute; it does not keep a process running.
- Each invocation processes up to `CRON_BATCH_SIZE` enabled websites (default 50), with up to 25 concurrent checks. If more websites are enabled than fit in a batch, older/least-recently-checked websites are selected first and the full fleet will take longer than one minute to cycle. Increase capacity only after testing Vercel function duration and target response times.
- Vercel Hobby functions have execution-time and usage limits. This project sets the function maximum to 10 seconds and uses a 4.5-second default request timeout to leave time for database work. It cannot promise a strict one-minute result for an arbitrarily large website list or slow targets.
- External scheduler availability and its free-plan limits are outside Vercel. Monitor the scheduler's delivery history.
- Vercel Hobby is intended for personal, non-commercial use; check Vercel's current terms if this becomes a commercial service.
- A target host may ignore monitoring traffic or still sleep/suspend. A ping does not guarantee another provider will keep a free-tier service awake.

## MongoDB Atlas setup

1. Create a MongoDB Atlas cluster and database user.
2. Add the required network access rule in Atlas. For a Vercel deployment, outbound IPs may not be fixed on Hobby; review Atlas/Vercel networking guidance before production use.
3. Copy the Atlas connection string, set the database name (for example `teddy_uptime`), and add it as `MONGODB_URI` in Vercel.
4. Never expose the URI in browser JavaScript or commit it to Git.

## Local development

1. Copy `.env.example` to `.env` and fill in the values.
2. Run `npm install` then `npm start`.
3. Open `http://localhost:3000`.

Local mode retains the original in-process scheduler. The Vercel deployment uses the external scheduler endpoint instead.

## API routes

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/me`
- `GET /api/monitors`
- `POST /api/monitors`
- `PATCH /api/monitors/:id`
- `DELETE /api/monitors/:id`
- `GET /api/monitors/:id/history?page=1`
- `GET /api/admin/overview` (admin only)
- `PATCH /api/admin/users/:id` (admin only)
- `DELETE /api/admin/users/:id` (admin only)
- `GET /api/health`
- `POST /api/cron/ping` (requires `Authorization: Bearer CRON_SECRET`)

## Project structure

```text
api/[...route].js   Vercel serverless catch-all
public/             Responsive frontend
src/server.js       Express app, authentication, API routes, DB bootstrap
src/models.js       MongoDB schemas
src/security.js     JWT cookie authentication and role checks
src/monitoring.js   Website checks, scheduler batch and history persistence
vercel.json         Vercel function and SPA routing configuration
```
