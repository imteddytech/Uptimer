const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';

// How often to ping. Default: every 10 minutes.
const INTERVAL_MINUTES = Number(process.env.PING_INTERVAL_MINUTES) || 10;
const INTERVAL_MS = INTERVAL_MINUTES * 60 * 1000;
const TIMEOUT_MS = 20 * 1000;
const HISTORY_LIMIT = 24;

function parseUrls(raw) {
  const seen = new Set();
  const list = [];
  for (const entry of raw.split(',')) {
    const value = entry.trim();
    if (!value || seen.has(value)) continue;
    try {
      const parsed = new URL(value);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error('not http(s)');
      seen.add(value);
      list.push(value);
    } catch {
      console.warn(`Skipping invalid URL: ${value}`);
    }
  }
  return list;
}

// Public label: host + path only, so query strings (which can hold tokens) never reach the dashboard.
function displayName(url) {
  const u = new URL(url);
  return u.host + (u.pathname !== '/' ? u.pathname : '');
}

const urls = parseUrls(process.env.RENDER_APP_URL || '');
if (urls.length === 0) {
  console.warn('No URLs found in RENDER_APP_URL. Set it to a comma-separated list of URLs to ping.');
}

const sites = urls.map((url) => ({
  url,
  name: displayName(url),
  ok: null,
  status: null,
  ms: null,
  error: null,
  checkedAt: null,
  history: [],
}));

let pinging = false;
let nextPingAt = Date.now() + INTERVAL_MS;

async function pingSite(site) {
  const started = Date.now();
  let result;
  try {
    const resp = await fetch(site.url, {
      headers: { 'User-Agent': 'uptimer/2.0' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'follow',
    });
    await resp.body?.cancel();
    // Any response below 500 means the app is awake.
    result = { ok: resp.status < 500, status: resp.status, error: null };
  } catch (err) {
    const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
    result = {
      ok: false,
      status: null,
      error: timedOut ? `Timed out after ${TIMEOUT_MS / 1000}s` : (err.cause?.code || err.message),
    };
  }

  const ms = Date.now() - started;
  site.ok = result.ok;
  site.status = result.status;
  site.error = result.error;
  site.ms = ms;
  site.checkedAt = Date.now();
  site.history.push({ t: site.checkedAt, ok: result.ok, ms });
  if (site.history.length > HISTORY_LIMIT) site.history.shift();

  const tag = result.ok ? 'OK ' : 'FAIL';
  console.log(`[${new Date().toISOString()}] ${tag} ${site.name} ${result.status ?? result.error} (${ms}ms)`);
}

async function pingAll() {
  if (pinging) return;
  pinging = true;
  try {
    await Promise.all(sites.map(pingSite));
  } finally {
    pinging = false;
  }
}

function cycle() {
  nextPingAt = Date.now() + INTERVAL_MS;
  pingAll();
}

app.get('/api/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    intervalMs: INTERVAL_MS,
    serverTime: Date.now(),
    nextPingAt,
    pinging,
    sites: sites.map(({ url, ...publicSite }) => publicSite),
  });
});

app.use(express.static(path.join(__dirname, 'public')));

setInterval(cycle, INTERVAL_MS);
cycle();

app.listen(PORT, HOST, () => {
  console.log(`Dashboard on http://${HOST}:${PORT}`);
  console.log(`Pinging ${sites.length} site(s) every ${INTERVAL_MINUTES} minute(s)`);
});
