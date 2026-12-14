// TEDDY-TECH UPTIME MONITOR configuration.
// Edit these non-secret settings here. Keep credentials and secrets in Vercel Environment Variables.

module.exports = Object.freeze({
  appName: 'TEDDY-TECH UPTIME MONITOR',

  // Monitoring defaults
  pingIntervalSeconds: 60,
  pingTimeoutMs: 4500,
  cronBatchSize: 50,

  // Account and dashboard limits
  maxMonitorsPerUser: 100,
  historyPageSize: 50,

  // Security / application behavior
  productionCookieSecure: true,
  monitorRedirects: false,
  maxConcurrentPings: 10
});
