const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
let currentUser = null;
let monitors = [];
let activePage = 'overview';
let activeMonitor = null;
let historyPage = 1;
let historyPages = 1;
let refreshTimer = null;

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function dateTime(value) {
  if (!value) return 'Not checked yet';
  return new Date(value).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function shortTime(value) {
  return value ? new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
}
function statusMarkup(status) {
  const safe = ['up', 'down', 'pending'].includes(status) ? status : 'pending';
  return `<span class="status ${safe}">${safe === 'up' ? 'Online' : safe === 'down' ? 'Offline' : 'Pending'}</span>`;
}
function showToast(message) {
  const toast = $('#toast'); toast.textContent = message; toast.classList.remove('hidden');
  clearTimeout(showToast.timer); showToast.timer = setTimeout(() => toast.classList.add('hidden'), 3200);
}
function showAuthError(message) { $('#authError').textContent = message; $('#authError').classList.remove('hidden'); }
function setAuthTab(tab) {
  $$('.tab').forEach(button => button.classList.toggle('active', button.dataset.authTab === tab));
  $('#loginForm').classList.toggle('hidden', tab !== 'login');
  $('#registerForm').classList.toggle('hidden', tab !== 'register');
  $('#authError').classList.add('hidden');
}
function showApp() {
  $('#authView').classList.add('hidden'); $('#appView').classList.remove('hidden');
  $('#profileName').textContent = currentUser.name; $('#profileEmail').textContent = currentUser.email;
  $('#avatar').textContent = (currentUser.name || 'T').charAt(0).toUpperCase();
  $('#welcomeName').textContent = (currentUser.name || 'there').split(' ')[0];
  $$('.admin-only').forEach(el => el.classList.toggle('hidden', currentUser.role !== 'admin'));
  loadDashboard();
  clearInterval(refreshTimer); refreshTimer = setInterval(() => {
    if (activePage === 'detail' && activeMonitor) loadHistory(activeMonitor._id, historyPage, true);
    else loadDashboard(true);
  }, 30000);
}
function showLogin() {
  currentUser = null; clearInterval(refreshTimer);
  $('#appView').classList.add('hidden'); $('#authView').classList.remove('hidden');
  $('#loginForm').reset(); $('#registerForm').reset(); setAuthTab('login');
}
function navigate(page) {
  if (page === 'admin' && currentUser.role !== 'admin') page = 'overview';
  activePage = page;
  ['overview', 'websites', 'detail', 'admin'].forEach(name => $(`#${name}Page`).classList.toggle('hidden', name !== page));
  $$('.nav-link').forEach(el => el.classList.toggle('active', el.dataset.page === page || (page === 'detail' && el.dataset.page === 'websites')));
  const titles = { overview: 'Overview', websites: 'My websites', detail: 'Website details', admin: 'Admin console' };
  $('#pageTitle').textContent = titles[page]; $('#pageCrumb').textContent = titles[page].toUpperCase();
  $('#sidebar').classList.remove('open');
  if (page === 'overview' || page === 'websites') loadDashboard();
  if (page === 'admin') loadAdmin();
}
function openModal() { $('#modal').classList.remove('hidden'); $('#addError').classList.add('hidden'); $('#addForm').reset(); }
function closeModal() { $('#modal').classList.add('hidden'); }
function monitorCard(monitor, compact = false) {
  const metrics = `<div class="monitor-card-bottom"><span>Last checked <b>${escapeHtml(shortTime(monitor.lastCheckedAt))}</b></span><span>Response <b>${monitor.lastResponseTimeMs == null ? '—' : `${monitor.lastResponseTimeMs} ms`}</b></span></div>`;
  return `<article class="monitor-card"><div class="monitor-card-top"><div class="site-icon">${escapeHtml((monitor.name || 'W').charAt(0).toUpperCase())}</div><div class="site-info"><b>${escapeHtml(monitor.name)}</b><a class="site-url" href="${escapeHtml(monitor.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(monitor.url)}</a></div>${statusMarkup(monitor.enabled ? monitor.lastStatus : 'pending')}</div>${metrics}<div class="monitor-card-bottom"><span>24h uptime <b>${monitor.uptime24h == null ? '—' : `${monitor.uptime24h}%`}</b></span><div class="monitor-actions"><button class="mini-btn" data-detail="${monitor._id}">History</button><button class="mini-btn" data-toggle="${monitor._id}" data-enabled="${monitor.enabled}">${monitor.enabled ? 'Pause' : 'Resume'}</button></div></div></article>`;
}
function monitorRow(monitor) {
  return `<article class="monitor-row"><div class="site-icon">${escapeHtml((monitor.name || 'W').charAt(0).toUpperCase())}</div><div class="site-info"><b>${escapeHtml(monitor.name)}</b><a class="site-url" href="${escapeHtml(monitor.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(monitor.url)}</a></div>${statusMarkup(monitor.enabled ? monitor.lastStatus : 'pending')}<div class="row-metrics"><div class="row-metric"><span>24H UPTIME</span><b>${monitor.uptime24h == null ? '—' : `${monitor.uptime24h}%`}</b></div><div class="row-metric"><span>RESPONSE</span><b>${monitor.lastResponseTimeMs == null ? '—' : `${monitor.lastResponseTimeMs} ms`}</b></div></div><div class="monitor-actions"><button class="mini-btn" data-detail="${monitor._id}">History</button><button class="mini-btn" data-toggle="${monitor._id}" data-enabled="${monitor.enabled}">${monitor.enabled ? 'Pause' : 'Resume'}</button><button class="mini-btn" data-delete="${monitor._id}">Delete</button></div></article>`;
}
async function loadDashboard(silent = false) {
  try {
    const data = await api('/monitors'); monitors = data.monitors || [];
    const online = monitors.filter(m => m.enabled && m.lastStatus === 'up').length;
    const offline = monitors.filter(m => m.enabled && m.lastStatus === 'down').length;
    $('#statTotal').textContent = monitors.length; $('#statOnline').textContent = online; $('#statOffline').textContent = offline;
    $('#statChecks').textContent = monitors.reduce((sum, m) => sum + (m.checks24h || 0), 0).toLocaleString();
    $('#overviewMonitors').innerHTML = monitors.slice(0, 6).map(m => monitorCard(m, true)).join('');
    $('#emptyOverview').classList.toggle('hidden', monitors.length !== 0);
    $('#allMonitors').innerHTML = filteredMonitors().map(monitorRow).join('');
    $('#emptyWebsites').classList.toggle('hidden', monitors.length !== 0);
    $('#monitorCount').textContent = `${monitors.length} website${monitors.length === 1 ? '' : 's'}`;
  } catch (err) { if (!silent) showToast(err.message); }
}
function filteredMonitors() {
  const term = ($('#monitorSearch')?.value || '').toLowerCase().trim();
  return monitors.filter(m => !term || m.name.toLowerCase().includes(term) || m.url.toLowerCase().includes(term));
}
async function loadHistory(id, page = 1, silent = false) {
  try {
    const data = await api(`/monitors/${id}/history?page=${page}`);
    activeMonitor = monitors.find(m => m._id === id) || activeMonitor;
    historyPage = data.page; historyPages = Math.max(1, data.pages);
    $('#detailHeader').innerHTML = `<div class="monitor-card-top"><div class="site-icon">${escapeHtml(data.monitor.name.charAt(0).toUpperCase())}</div><div class="site-info"><b>${escapeHtml(data.monitor.name)}</b><a class="site-url" href="${escapeHtml(data.monitor.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(data.monitor.url)}</a></div>${statusMarkup(activeMonitor?.enabled ? activeMonitor.lastStatus : 'pending')}</div><div class="monitor-actions"><button class="mini-btn" data-toggle="${id}" data-enabled="${activeMonitor?.enabled}">${activeMonitor?.enabled ? 'Pause monitor' : 'Resume monitor'}</button></div>`;
    $('#detailUptime').textContent = activeMonitor?.uptime24h == null ? '—' : `${activeMonitor.uptime24h}%`;
    $('#detailResponse').textContent = activeMonitor?.avgResponse24h == null ? '—' : `${activeMonitor.avgResponse24h} ms`;
    $('#detailChecks').textContent = Number(data.total).toLocaleString();
    $('#historyRows').innerHTML = data.records.length ? data.records.map(record => `<div class="history-row"><span>${statusMarkup(record.status)}</span><span>${record.statusCode || '—'}</span><span>${record.responseTimeMs == null ? '—' : `${record.responseTimeMs} ms`}</span><span class="muted">${escapeHtml(dateTime(record.checkedAt))}${record.error ? `<br><span title="${escapeHtml(record.error)}">${escapeHtml(record.error.slice(0, 45))}</span>` : ''}</span></div>`).join('') : '<div class="empty-state"><h3>No ping history yet</h3><p>The first monitoring result will appear after the next check.</p></div>';
    $('#historyPageLabel').textContent = `Page ${historyPage} of ${historyPages} · ${data.total} records`;
    $('#historyPrev').disabled = historyPage <= 1; $('#historyNext').disabled = historyPage >= historyPages;
    if (!silent) navigate('detail');
  } catch (err) { showToast(err.message); }
}
async function loadAdmin() {
  try {
    const data = await api('/admin/overview');
    $('#adminUsers').textContent = data.stats.users; $('#adminMonitors').textContent = data.stats.monitors; $('#adminOnline').textContent = data.stats.online; $('#adminPings').textContent = data.stats.pings.toLocaleString();
    $('#adminUserRows').innerHTML = data.users.map(user => `<div class="user-row"><div><b>${escapeHtml(user.name)}</b><small>${escapeHtml(user.email)}</small></div><span class="role-pill ${user.role}">${escapeHtml(user.role)}</span><span>${user.active ? '<span class="status up">Active</span>' : '<span class="status down">Disabled</span>'}</span><span class="muted">${escapeHtml(new Date(user.createdAt).toLocaleDateString())}</span><button class="user-action" data-user-toggle="${user._id}" data-active="${user.active}">${user.active ? 'Disable' : 'Enable'}</button></div>`).join('');
    $('#adminMonitorRows').innerHTML = data.monitors.map(m => monitorRow({ ...m, ownerId: m.owner?._id, name: `${m.name} · ${m.owner?.email || 'unknown owner'}` })).join('') || '<div class="empty-state"><p>No websites have been added.</p></div>';
  } catch (err) { showToast(err.message); }
}

$$('[data-auth-tab]').forEach(button => button.addEventListener('click', () => setAuthTab(button.dataset.authTab)));
$('#loginForm').addEventListener('submit', async event => {
  event.preventDefault(); $('#authError').classList.add('hidden');
  const body = Object.fromEntries(new FormData(event.currentTarget));
  try { const data = await api('/auth/login', { method: 'POST', body: JSON.stringify(body) }); currentUser = data.user; showApp(); }
  catch (err) { showAuthError(err.message); }
});
$('#registerForm').addEventListener('submit', async event => {
  event.preventDefault(); $('#authError').classList.add('hidden');
  const body = Object.fromEntries(new FormData(event.currentTarget));
  try { const data = await api('/auth/register', { method: 'POST', body: JSON.stringify(body) }); currentUser = data.user; showApp(); }
  catch (err) { showAuthError(err.message); }
});
$('#logoutBtn').addEventListener('click', async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); showLogin(); });
$$('.nav-link').forEach(button => button.addEventListener('click', () => navigate(button.dataset.page)));
$$('[data-goto]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.goto)));
$('#menuBtn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
$('#addWebsiteTop').addEventListener('click', openModal);
$$('[data-add]').forEach(button => button.addEventListener('click', openModal));
$('#closeModal').addEventListener('click', closeModal); $('#cancelModal').addEventListener('click', closeModal);
$('#modal').addEventListener('click', event => { if (event.target === $('#modal')) closeModal(); });
$('#addForm').addEventListener('submit', async event => {
  event.preventDefault(); $('#addError').classList.add('hidden');
  const body = Object.fromEntries(new FormData(event.currentTarget));
  try { await api('/monitors', { method: 'POST', body: JSON.stringify(body) }); closeModal(); showToast('Website added. Monitoring will begin on the next scheduler check.'); await loadDashboard(); if (activePage === 'overview') navigate('overview'); }
  catch (err) { $('#addError').textContent = err.message; $('#addError').classList.remove('hidden'); }
});
$('#monitorSearch').addEventListener('input', () => { $('#allMonitors').innerHTML = filteredMonitors().map(monitorRow).join(''); });
$('#backToWebsites').addEventListener('click', () => navigate('websites'));
$('#historyPrev').addEventListener('click', () => activeMonitor && loadHistory(activeMonitor._id, Math.max(1, historyPage - 1)));
$('#historyNext').addEventListener('click', () => activeMonitor && loadHistory(activeMonitor._id, Math.min(historyPages, historyPage + 1)));
document.addEventListener('click', async event => {
  const detail = event.target.closest('[data-detail]');
  if (detail) { const monitor = monitors.find(m => m._id === detail.dataset.detail); activeMonitor = monitor; await loadHistory(detail.dataset.detail); return; }
  const toggle = event.target.closest('[data-toggle]');
  if (toggle) {
    try { await api(`/monitors/${toggle.dataset.toggle}`, { method: 'PATCH', body: JSON.stringify({ enabled: toggle.dataset.enabled !== 'true' }) }); showToast(toggle.dataset.enabled === 'true' ? 'Monitoring paused.' : 'Monitoring resumed.'); await loadDashboard(true); if (activePage === 'detail' && activeMonitor) loadHistory(activeMonitor._id, historyPage, true); if (activePage === 'admin') loadAdmin(); }
    catch (err) { showToast(err.message); } return;
  }
  const remove = event.target.closest('[data-delete]');
  if (remove) {
    if (!confirm('Delete this website and all of its ping history? This cannot be undone.')) return;
    try { await api(`/monitors/${remove.dataset.delete}`, { method: 'DELETE' }); showToast('Website and history deleted.'); await loadDashboard(true); if (activePage === 'admin') loadAdmin(); }
    catch (err) { showToast(err.message); } return;
  }
  const userToggle = event.target.closest('[data-user-toggle]');
  if (userToggle) {
    try { await api(`/admin/users/${userToggle.dataset.userToggle}`, { method: 'PATCH', body: JSON.stringify({ active: userToggle.dataset.active !== 'true' }) }); showToast('User account updated.'); loadAdmin(); }
    catch (err) { showToast(err.message); }
  }
});
$('#year').textContent = new Date().getFullYear();
(async function init() {
  try { const data = await api('/me'); currentUser = data.user; showApp(); }
  catch { showLogin(); }
})();
