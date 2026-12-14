require('dotenv').config();
const path = require('node:path');
require('express-async-errors');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { User, Monitor, Ping } = require('./models');
const { createToken, setAuthCookie, requireAuth, requireAdmin } = require('./security');
const { runMonitorBatch, startMonitoring } = require('./monitoring');
const config = require('../config');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const APP_NAME = config.appName;
const maxMonitors = Math.max(1, Number(config.maxMonitorsPerUser || 100));
const pageSize = Math.min(100, Math.max(10, Number(config.historyPageSize || 50)));

if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required.');
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters.');

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public')));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Please try again later.' } });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 180, standardHeaders: 'draft-7', legacyHeaders: false });
app.use('/api', apiLimiter);

function cleanUser(user) {
  return { id: user._id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt };
}
function validEmail(email) { return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 190; }
function validUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !!url.hostname; } catch { return false; }
}
function ownsMonitor(req, monitor) { return req.user.role === 'admin' || monitor.owner.toString() === req.user._id.toString(); }

let databaseReady;
let adminReady;
async function ensureDatabase() {
  if (mongoose.connection.readyState !== 1) {
    if (!databaseReady) {
      databaseReady = mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 })
        .catch(err => { databaseReady = null; throw err; });
    }
    await databaseReady;
  }
  if (!adminReady) {
    adminReady = bootstrapAdmin().catch(err => { adminReady = null; throw err; });
  }
  await adminReady;
}

app.use(async (req, res, next) => {
  try { await ensureDatabase(); next(); }
  catch (err) {
    console.error('[database] Connection/bootstrap error:', err.message);
    res.status(503).json({ error: 'Database temporarily unavailable. Please retry.' });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true, service: APP_NAME, database: mongoose.connection.readyState === 1 }));

// External scheduler endpoint. Configure cron-job.org to send Authorization: Bearer <CRON_SECRET>.
app.post('/api/cron/ping', async (req, res) => {
  const supplied = String(req.get('authorization') || '');
  const expected = `Bearer ${process.env.CRON_SECRET || ''}`;
  const crypto = require('node:crypto');
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (!process.env.CRON_SECRET || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Unauthorized scheduler request.' });
  }
  const result = await runMonitorBatch({ limit: Number(config.cronBatchSize || 50) });
  res.json({ ok: true, ...result });
});

app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (name.length < 2 || name.length > 80) return res.status(400).json({ error: 'Name must be between 2 and 80 characters.' });
    if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (password.length < 10 || password.length > 128) return res.status(400).json({ error: 'Password must be 10–128 characters.' });
    if (await User.exists({ email })) return res.status(409).json({ error: 'An account with this email already exists.' });
    const user = await User.create({ name, email, passwordHash: await bcrypt.hash(password, 12) });
    setAuthCookie(res, createToken(user));
    res.status(201).json({ user: cleanUser(user) });
  } catch (err) { res.status(500).json({ error: err.code === 11000 ? 'Email already registered.' : 'Could not create your account.' }); }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = await User.findOne({ email });
  if (!user || !user.active || !(await bcrypt.compare(password, user.passwordHash))) return res.status(401).json({ error: 'Incorrect email or password.' });
  setAuthCookie(res, createToken(user));
  res.json({ user: cleanUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('teddy_uptime_auth', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/' });
  res.json({ ok: true });
});
app.get('/api/me', requireAuth, (req, res) => res.json({ user: cleanUser(req.user) }));

app.get('/api/monitors', requireAuth, async (req, res) => {
  const filter = req.user.role === 'admin' && req.query.all === 'true' ? {} : { owner: req.user._id };
  const monitors = await Monitor.find(filter).sort({ createdAt: -1 }).lean();
  const ids = monitors.map(m => m._id);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const stats = await Ping.aggregate([
    { $match: { monitor: { $in: ids }, checkedAt: { $gte: since } } },
    { $group: { _id: '$monitor', checks: { $sum: 1 }, up: { $sum: { $cond: [{ $eq: ['$status', 'up'] }, 1, 0] } }, avg: { $avg: '$responseTimeMs' } } }
  ]);
  const byId = new Map(stats.map(s => [s._id.toString(), s]));
  res.json({ monitors: monitors.map(m => {
    const s = byId.get(m._id.toString());
    return { ...m, owner: undefined, ownerId: m.owner.toString(), checks24h: s?.checks || 0, uptime24h: s?.checks ? Math.round(s.up / s.checks * 10000) / 100 : null, avgResponse24h: s?.avg == null ? null : Math.round(s.avg) };
  }) });
});

app.post('/api/monitors', requireAuth, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const url = String(req.body.url || '').trim();
  if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Website name must be between 2 and 100 characters.' });
  if (!validUrl(url)) return res.status(400).json({ error: 'Enter a valid http:// or https:// URL.' });
  const count = await Monitor.countDocuments({ owner: req.user._id });
  if (count >= maxMonitors && req.user.role !== 'admin') return res.status(403).json({ error: `Your account limit is ${maxMonitors} websites.` });
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return res.status(400).json({ error: 'URLs containing credentials are not allowed.' });
    const monitor = await Monitor.create({ owner: req.user._id, name, url: parsed.toString() });
    res.status(201).json({ monitor });
  } catch (err) { res.status(400).json({ error: err.message || 'Could not add this website.' }); }
});

app.patch('/api/monitors/:id', requireAuth, async (req, res) => {
  const monitor = await Monitor.findById(req.params.id);
  if (!monitor) return res.status(404).json({ error: 'Website not found.' });
  if (!ownsMonitor(req, monitor)) return res.status(403).json({ error: 'Not allowed.' });
  if (typeof req.body.enabled === 'boolean') monitor.enabled = req.body.enabled;
  if (req.body.name !== undefined) {
    const name = String(req.body.name).trim();
    if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Name must be between 2 and 100 characters.' });
    monitor.name = name;
  }
  if (req.body.url !== undefined) {
    const url = String(req.body.url).trim();
    if (!validUrl(url)) return res.status(400).json({ error: 'Enter a valid HTTP or HTTPS URL.' });
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return res.status(400).json({ error: 'URLs containing credentials are not allowed.' });
    monitor.url = parsed.toString();
  }
  await monitor.save();
  res.json({ monitor });
});

app.delete('/api/monitors/:id', requireAuth, async (req, res) => {
  const monitor = await Monitor.findById(req.params.id);
  if (!monitor) return res.status(404).json({ error: 'Website not found.' });
  if (!ownsMonitor(req, monitor)) return res.status(403).json({ error: 'Not allowed.' });
  await Promise.all([Ping.deleteMany({ monitor: monitor._id }), monitor.deleteOne()]);
  res.json({ ok: true });
});

app.get('/api/monitors/:id/history', requireAuth, async (req, res) => {
  const monitor = await Monitor.findById(req.params.id).lean();
  if (!monitor) return res.status(404).json({ error: 'Website not found.' });
  if (!ownsMonitor(req, monitor)) return res.status(403).json({ error: 'Not allowed.' });
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const [records, total] = await Promise.all([
    Ping.find({ monitor: monitor._id }).sort({ checkedAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
    Ping.countDocuments({ monitor: monitor._id })
  ]);
  res.json({ monitor: { id: monitor._id, name: monitor.name, url: monitor.url }, records, page, pageSize, total, pages: Math.ceil(total / pageSize) });
});

app.get('/api/admin/overview', requireAuth, requireAdmin, async (req, res) => {
  const [users, monitors, pings, online] = await Promise.all([
    User.countDocuments(), Monitor.countDocuments(), Ping.countDocuments(), Monitor.countDocuments({ lastStatus: 'up', enabled: true })
  ]);
  const latestUsers = await User.find().select('name email role active createdAt').sort({ createdAt: -1 }).limit(100).lean();
  const latestMonitors = await Monitor.find().populate('owner', 'name email').sort({ createdAt: -1 }).limit(100).lean();
  res.json({ stats: { users, monitors, pings, online }, users: latestUsers, monitors: latestMonitors });
});

app.patch('/api/admin/users/:id', requireAuth, requireAdmin, async (req, res) => {
  if (req.params.id === req.user._id.toString()) return res.status(400).json({ error: 'You cannot deactivate your own admin account.' });
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (typeof req.body.active === 'boolean') user.active = req.body.active;
  if (['user', 'admin'].includes(req.body.role)) user.role = req.body.role;
  await user.save();
  res.json({ user: cleanUser(user) });
});

app.delete('/api/admin/users/:id', requireAuth, requireAdmin, async (req, res) => {
  if (req.params.id === req.user._id.toString()) return res.status(400).json({ error: 'You cannot delete your own admin account.' });
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  const monitors = await Monitor.find({ owner: user._id }).select('_id');
  await Promise.all([Ping.deleteMany({ owner: user._id }), Monitor.deleteMany({ owner: user._id }), user.deleteOne()]);
  res.json({ ok: true, deletedMonitors: monitors.length });
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error('[api] Request error:', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

async function bootstrapAdmin() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || '');
  if (!email || !password) {
    console.warn('[admin] ADMIN_EMAIL/ADMIN_PASSWORD not set; create a normal user then configure admin credentials and restart.');
    return;
  }
  if (password.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters.');
  let user = await User.findOne({ email });
  if (!user) {
    user = await User.create({ name: 'Administrator', email, passwordHash: await bcrypt.hash(password, 12), role: 'admin' });
    console.log(`[admin] Created administrator account: ${email}`);
  } else if (user.role !== 'admin') {
    user.role = 'admin';
    await user.save();
    console.log(`[admin] Promoted configured account to admin: ${email}`);
  }
}

module.exports = app;

// Running locally keeps the original always-on mode. Vercel imports this app as a
// serverless function and relies on the external cron trigger instead.
if (require.main === module) {
  ensureDatabase().then(() => {
    app.listen(PORT, '0.0.0.0', () => console.log(`[server] ${APP_NAME} listening on port ${PORT}`));
    startMonitoring();
  }).catch(err => { console.error('[startup] MongoDB connection failed:', err.message); process.exit(1); });
}

process.on('unhandledRejection', err => console.error('[process] Unhandled rejection:', err));
