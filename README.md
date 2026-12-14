# Uptimer

Pings your apps hosted on free tiers (Render, Heroku, Fly and similar) every 10 minutes so they don't fall asleep, and shows a live dashboard of every ping.

Open the app's URL in a browser to see:

- a countdown to the next ping
- every website being pinged, whether it's up, the status code and response time
- when each site was last pinged, plus its last 24 results

## Setup

Set these environment variables:

| Variable | Required | Description |
| --- | --- | --- |
| `RENDER_APP_URL` | yes | Comma-separated URLs to ping, e.g. `https://app1.onrender.com,https://app2.onrender.com` |
| `PING_INTERVAL_MINUTES` | no | Minutes between pings. Default `10` |

Run locally:

```bash
npm install
RENDER_APP_URL=https://app1.onrender.com npm start
```

Then open http://localhost:3000.

## Notes

- The dashboard is public. It shows each URL's host and path only; query strings are never shown.
- A site counts as up when it answers with a status below 500. Timeouts (20s) and connection errors count as down.
- `GET /api/status` returns the same data as JSON.
- The pinger itself must stay awake. On Fly, `min_machines_running = 1` is set for that reason. On a free host that sleeps, host the pinger somewhere that doesn't.

<p>
  <a href="https://dashboard.heroku.com/new?template=https://github.com/cheekydavy/uptimer">
    <img src="https://img.shields.io/badge/Deploy-Heroku-green?logo=heroku" alt="Deploy on Heroku" width="200">
  </a>
</p>
