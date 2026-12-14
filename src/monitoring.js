const dns = require('node:dns').promises;
const crypto = require('node:crypto');
const ipaddr = require('ipaddr.js');
const { Monitor, Ping, JobLock } = require('./models');
const config = require('../config');

const intervalMs = Math.max(30, Number(config.pingIntervalSeconds || 60)) * 1000;
const timeoutMs = Math.max(1000, Number(config.pingTimeoutMs || (process.env.VERCEL ? 4500 : 15000)));


function isPublicAddress(address) {
  try {
    const parsed = ipaddr.parse(address);
    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) return isPublicAddress(parsed.toIPv4Address().toString());
    return parsed.range() === 'unicast';
  } catch { return false; }
}

async function assertPublicTarget(urlString) {
  const url = new URL(urlString);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS URLs are supported.');
  if (url.username || url.password) throw new Error('URLs containing credentials are not allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error('Private network targets are not allowed.');
  const addresses = await dns.lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) {
    throw new Error('This URL resolves to a private or reserved network address and cannot be monitored.');
  }
  return url;
}

async function pingMonitor(monitor) {
  const checkedAt = new Date();
  const started = Date.now();
  let status = 'down';
  let statusCode;
  let responseTimeMs;
  let error;
  try {
    const url = await assertPublicTarget(monitor.url);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'TEDDY-TECH-Uptime-Monitor/1.0' }
      });
      statusCode = response.status;
      status = response.status >= 200 && response.status < 400 ? 'up' : 'down';
      // Cancel the body so large pages are not downloaded or retained.
      if (response.body) await response.body.cancel().catch(() => {});
    } finally { clearTimeout(timeout); }
  } catch (err) {
    error = err.name === 'AbortError' ? `Request timed out after ${timeoutMs}ms` : String(err.message || 'Request failed').slice(0, 500);
  }
  responseTimeMs = Date.now() - started;

  await Ping.create({ monitor: monitor._id, owner: monitor.owner, checkedAt, status, statusCode, responseTimeMs, error });
  await Monitor.updateOne({ _id: monitor._id }, {
    $set: {
      lastCheckedAt: checkedAt,
      lastStatus: status,
      lastStatusCode: statusCode,
      lastResponseTimeMs: responseTimeMs
    },
    $inc: {
      totalChecks: 1,
      ...(status === 'up' ? { successfulChecks: 1 } : { consecutiveFailures: 1 })
    },
    ...(status === 'up' ? { $unset: { consecutiveFailures: 1 } } : {})
  });
}

async function runMonitorCycle() {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + 10 * 60 * 1000);
  const holder = `${process.pid}-${crypto.randomUUID()}`;
  try {
    const lock = await JobLock.findOneAndUpdate(
      { _id: 'minute-monitor-cycle', lockedUntil: { $lte: now } },
      { $set: { lockedUntil: leaseUntil, holder } },
      { upsert: true, new: true }
    );
    if (!lock || lock.holder !== holder) return;
  } catch (err) {
    // Duplicate-key means another process acquired the lease.
    if (err.code === 11000) return;
    console.error('[monitor] Could not acquire scheduler lease:', err.message);
    return;
  }

  try {
    const monitors = await Monitor.find({ enabled: true }).lean();
    // Limit concurrency so a large monitor list does not create an uncontrolled request burst.
    const concurrency = Math.max(1, Number(config.maxConcurrentPings || 10));
    for (let i = 0; i < monitors.length; i += concurrency) {
      await Promise.all(monitors.slice(i, i + concurrency).map(async monitor => {
        try { await pingMonitor(monitor); }
        catch (err) { console.error(`[monitor] ${monitor.url}:`, err.message); }
      }));
    }
  } finally {
    await JobLock.updateOne({ _id: 'minute-monitor-cycle', holder }, { $set: { lockedUntil: new Date(0) } }).catch(() => {});
  }
}


// Serverless batch used by the external minute scheduler on Vercel Hobby.
// Oldest-checked monitors are selected first so larger installations make progress.
async function runMonitorBatch({ limit = 50 } = {}) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const now = new Date();
  const holder = `vercel-${crypto.randomUUID()}`;
  const leaseUntil = new Date(now.getTime() + 9 * 1000);
  try {
    const lock = await JobLock.findOneAndUpdate(
      { _id: 'minute-monitor-cycle', lockedUntil: { $lte: now } },
      { $set: { lockedUntil: leaseUntil, holder } },
      { upsert: true, new: true }
    );
    if (!lock || lock.holder !== holder) return { skipped: true, reason: 'Another monitoring run is active.', checked: 0 };
  } catch (err) {
    if (err.code === 11000) return { skipped: true, reason: 'Another monitoring run is active.', checked: 0 };
    throw err;
  }

  let checked = 0;
  let failedToRecord = 0;
  try {
    const monitors = await Monitor.find({ enabled: true })
      .sort({ lastCheckedAt: 1, createdAt: 1 })
      .limit(safeLimit)
      .lean();
    const concurrency = Math.min(25, safeLimit);
    for (let i = 0; i < monitors.length; i += concurrency) {
      const results = await Promise.allSettled(monitors.slice(i, i + concurrency).map(pingMonitor));
      for (const result of results) {
        if (result.status === 'fulfilled') checked += 1;
        else { failedToRecord += 1; console.error('[monitor] Could not record a ping:', result.reason?.message); }
      }
    }
    return { skipped: false, checked, failedToRecord, batchLimit: safeLimit, note: monitors.length === safeLimit ? 'More enabled websites may remain for the next scheduler run.' : undefined };
  } finally {
    await JobLock.updateOne({ _id: 'minute-monitor-cycle', holder }, { $set: { lockedUntil: new Date(0) } }).catch(() => {});
  }
}

function startMonitoring() {
  console.log(`[monitor] Scheduler enabled; interval=${intervalMs / 1000}s timeout=${timeoutMs}ms`);
  // Align checks to minute boundaries by checking once at startup and then every interval.
  runMonitorCycle().catch(err => console.error('[monitor] Cycle error:', err));
  setInterval(() => runMonitorCycle().catch(err => console.error('[monitor] Cycle error:', err)), intervalMs);
}

module.exports = { startMonitoring, runMonitorBatch };
