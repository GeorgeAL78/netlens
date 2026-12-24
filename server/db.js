import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { dbFile, databaseDir } from "./paths.js";
import { appCategory } from "./sitecats.js";
import { VIEW_WORKER, readOnlyIfView } from "./role.js";

const db = readOnlyIfView(new DatabaseSync(dbFile, { readOnly: VIEW_WORKER }));
db.exec("PRAGMA journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS clients (
    mac TEXT PRIMARY KEY,
    id TEXT,
    name TEXT,
    hostname TEXT,
    ip TEXT,
    type TEXT,
    last_seen INTEGER,
    blocked INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS usage_samples (
    ts INTEGER NOT NULL,
    ts_end INTEGER NOT NULL,
    mac TEXT NOT NULL,
    app_id INTEGER NOT NULL,
    cat_id INTEGER NOT NULL,
    bytes_rx INTEGER NOT NULL,
    bytes_tx INTEGER NOT NULL,
    activity_seconds INTEGER NOT NULL,
    PRIMARY KEY (ts, mac, app_id)
  );
  CREATE INDEX IF NOT EXISTS usage_mac_ts ON usage_samples (mac, ts);
  CREATE TABLE IF NOT EXISTS dpi_apps (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dpi_cats (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  -- Events from UniFi's SIEM / syslog export (server/siem.js). uid is a hash of the raw
  -- payload, so a replayed or re-read line is stored once.
  CREATE TABLE IF NOT EXISTS siem_events (
    uid TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,
    name TEXT,
    category TEXT,
    mac TEXT,
    data TEXT
  );
  CREATE INDEX IF NOT EXISTS siem_ts ON siem_events (ts);
  -- Live samples every 5 minutes (server/health.js, UU-C-056), kept 90 days.
  CREATE TABLE IF NOT EXISTS client_samples (
    ts INTEGER NOT NULL,
    mac TEXT NOT NULL,
    wired INTEGER,
    ap_mac TEXT,
    radio TEXT,
    channel INTEGER,
    width INTEGER,
    essid TEXT,
    signal INTEGER,
    noise INTEGER,
    tx_rate INTEGER,
    rx_rate INTEGER,
    satisfaction INTEGER,
    tx_retries INTEGER,
    tx_attempts INTEGER,
    PRIMARY KEY (mac, ts)
  );
  CREATE INDEX IF NOT EXISTS client_samples_ts ON client_samples (ts);
  -- Per-device history lookups, e.g. a device's last exact place (UU-C-168).
  CREATE INDEX IF NOT EXISTS client_samples_mac ON client_samples (mac, ts);
  CREATE TABLE IF NOT EXISTS device_samples (
    ts INTEGER NOT NULL,
    mac TEXT NOT NULL,
    name TEXT,
    type TEXT,
    model TEXT,
    state INTEGER,
    cpu REAL,
    mem REAL,
    temp REAL,
    uptime INTEGER,
    clients INTEGER,
    data TEXT,
    PRIMARY KEY (mac, ts)
  );
  -- IPS signature per "Threat blocked" event (UU-C-071), keyed by the siem_events uid.
  -- found = 0: looked up and not (yet) found; retried while the console still has flows.
  CREATE TABLE IF NOT EXISTS ips_details (
    uid TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    found INTEGER NOT NULL,
    data TEXT,
    checked_at INTEGER NOT NULL
  );
  -- Names for local MACs and IPs that are not current clients (UU-F-052): UniFi devices by
  -- every interface MAC and network address, and known (also offline) clients. Rebuilt
  -- from UniFi by health.refreshLocalNames; read by the report to name LAN destinations.
  -- Alerts (UU-C-114): "YouTube on the iPad over 2 h a day". A rule fires at most once a day.
  CREATE TABLE IF NOT EXISTS alert_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mac TEXT,
    mac_label TEXT,
    app TEXT,
    app_label TEXT,
    cat TEXT,
    cat_label TEXT,
    metric TEXT NOT NULL,
    limit_value INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS alert_events (
    rule_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    value INTEGER NOT NULL,
    fired_at INTEGER NOT NULL,
    PRIMARY KEY (rule_id, day)
  );
  -- Presence (UU-C-124): each device's current state and every change. "online" = UniFi has
  -- it connected; "lan" = UniFi does not, but it answers on the network; "off" = neither.
  CREATE TABLE IF NOT EXISTS presence_now (
    mac TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    since INTEGER NOT NULL,
    checked_at INTEGER NOT NULL,
    ip TEXT,
    method TEXT,
    verify TEXT
  );
  CREATE TABLE IF NOT EXISTS presence_log (
    mac TEXT NOT NULL,
    ts INTEGER NOT NULL,
    state TEXT NOT NULL,
    method TEXT,
    PRIMARY KEY (mac, ts)
  );
  -- Wi-Fi join attempts (UU-C-146): one row per attempt (n counts same-second repeats).
  CREATE TABLE IF NOT EXISTS wifi_joins (
    mac TEXT NOT NULL,
    ts INTEGER NOT NULL,
    ap TEXT NOT NULL DEFAULT '',
    result TEXT NOT NULL,
    stage TEXT,
    latency_ms INTEGER,
    n INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (mac, ts, ap, result)
  );
  CREATE INDEX IF NOT EXISTS wifi_joins_ts ON wifi_joins (ts);
  -- Addresses of watched sites (UU-C-135), from NetLens's own hourly lookups. A connection
  -- UniFi recorded only by IP (secure DNS hid the name) is named from here.
  CREATE TABLE IF NOT EXISTS watch_ips (
    ip TEXT NOT NULL,
    domain TEXT NOT NULL,
    category TEXT NOT NULL,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    PRIMARY KEY (ip, domain)
  );
  CREATE TABLE IF NOT EXISTS local_names (
    key TEXT NOT NULL,
    name TEXT NOT NULL,
    source TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (source, key)
  );
  -- UniFi's per-device daily totals (stat/report/daily.user), kept a year (UU-C-057).
  CREATE TABLE IF NOT EXISTS daily_device (
    day TEXT NOT NULL,
    mac TEXT NOT NULL,
    rx INTEGER,
    tx INTEGER,
    PRIMARY KEY (day, mac)
  );
  CREATE TABLE IF NOT EXISTS wan_samples (
    ts INTEGER PRIMARY KEY,
    status TEXT,
    isp TEXT,
    latency REAL,
    availability REAL,
    drops INTEGER,
    rx_rate REAL,
    tx_rate REAL,
    data TEXT
  );
  CREATE INDEX IF NOT EXISTS siem_mac_ts ON siem_events (mac, ts);
  -- Network 11's statistics engine per 5 minutes (UU-C-239): busiest rates in bits/s.
  CREATE TABLE IF NOT EXISTS wan_engine (
    ts INTEGER PRIMARY KEY,
    duration INTEGER,
    rx_max REAL,
    tx_max REAL,
    rx_bytes REAL,
    tx_bytes REAL,
    latency REAL,
    latency_max REAL,
    availability REAL
  );
  -- UniFi's RF scans (UU-C-241): how busy every channel was when an access point scanned. UniFi
  -- keeps only the latest per access point; NetLens keeps each one it sees, for channel advice.
  CREATE TABLE IF NOT EXISTS rf_scans (
    ts INTEGER NOT NULL,
    mac TEXT NOT NULL,
    radio TEXT NOT NULL,
    channel INTEGER NOT NULL,
    width INTEGER,
    util REAL,
    interf REAL,
    PRIMARY KEY (ts, mac, radio, channel)
  );
`);

const upsertClient = db.prepare(`
  INSERT INTO clients (mac, id, name, hostname, ip, type, last_seen, blocked)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(mac) DO UPDATE SET
    id = COALESCE(excluded.id, clients.id),
    name = COALESCE(excluded.name, clients.name),
    hostname = COALESCE(excluded.hostname, clients.hostname),
    ip = COALESCE(excluded.ip, clients.ip),
    type = COALESCE(excluded.type, clients.type),
    last_seen = MAX(clients.last_seen, excluded.last_seen),
    blocked = excluded.blocked
`);

const insertSample = db.prepare(`
  INSERT INTO usage_samples (ts, ts_end, mac, app_id, cat_id, bytes_rx, bytes_tx, activity_seconds)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(ts, mac, app_id) DO UPDATE SET
    ts_end = excluded.ts_end,
    cat_id = excluded.cat_id,
    bytes_rx = excluded.bytes_rx,
    bytes_tx = excluded.bytes_tx,
    activity_seconds = excluded.activity_seconds
`);

const upsertApp = db.prepare(`INSERT INTO dpi_apps (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name`);
const upsertCat = db.prepare(`INSERT INTO dpi_cats (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name`);
const setMeta = db.prepare(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
const getMeta = db.prepare(`SELECT value FROM meta WHERE key = ?`);
const setSettingStmt = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
const getSettingStmt = db.prepare(`SELECT value FROM settings WHERE key = ?`);

export function getSetting(key, fallback = null) {
  const row = getSettingStmt.get(key);
  if (row?.value == null || row.value === "") return fallback;
  return row.value;
}

export function setSetting(key, value) {
  if (value == null) return;
  setSettingStmt.run(key, String(value));
}

function seedSetting(key, value) {
  if (value == null || value === "") return;
  if (getSetting(key) == null) setSetting(key, value);
}

seedSetting("unifi_host", process.env.UNIFI_HOST || "192.168.1.1");
seedSetting("unifi_api_key", process.env.UNIFI_API_KEY);
seedSetting("unifi_site_id", process.env.UNIFI_SITE_ID);
seedSetting("unifi_site", process.env.UNIFI_SITE || "default");
seedSetting("port", process.env.PORT || "3780");
// Only an explicit TZ is stored; otherwise index.js falls back to the system timezone.
// Defaulting to America/New_York here overrode that fallback on every fresh install.
seedSetting("tz", process.env.TZ);
seedSetting("snapshot_minutes", process.env.SNAPSHOT_MINUTES || "5");

export const settingsFile = path.join(databaseDir, "unifi-settings.json");

function normalizeHost(host) {
  return String(host || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "");
}

// How often NetLens reads UniFi, in minutes (UU-C-144): whole minutes, 1 to 1440.
export const clampMinutes = (v) => Math.min(1440, Math.max(1, Math.round(Number(v)) || 5));

export function applyConnectionSettings({ host, apiKey, site, siteId, trayMode, siemPort, tz, snapshotMinutes } = {}) {
  if (tz) setSetting("tz", String(tz).trim());
  if (snapshotMinutes != null && snapshotMinutes !== "") setSetting("snapshot_minutes", String(clampMinutes(snapshotMinutes)));
  // Empty string clears these; undefined leaves them alone (v2's settings form omits them).
  if (siemPort != null) {
    const n = Number(siemPort);
    setSetting("siem_port", Number.isInteger(n) && n > 0 && n < 65536 ? String(n) : "");
  }
  if (host) setSetting("unifi_host", normalizeHost(host));
  if (apiKey != null && apiKey !== "") setSetting("unifi_api_key", String(apiKey).trim());
  if (site) setSetting("unifi_site", String(site).trim() || "default");
  if (siteId) setSetting("unifi_site_id", String(siteId).trim());
  if (trayMode != null) setSetting("tray_mode", trayMode ? "1" : "0");
}

export function readConnectionSettings() {
  return {
    host: getSetting("unifi_host", "192.168.1.1"),
    apiKey: getSetting("unifi_api_key", ""),
    site: getSetting("unifi_site", "default"),
    siteId: getSetting("unifi_site_id", ""),
    trayMode: getSetting("tray_mode", "0") === "1",
    siemPort: getSetting("siem_port", ""),
    snapshotMinutes: clampMinutes(getSetting("snapshot_minutes", "5")),
    groupGuests: getSetting("group_guests", "1") !== "0",
  };
}

// Never hand the API key back over HTTP. The UI only needs to know whether one is
// stored, so it can decide between "required" and "leave blank to keep".
export function publicConnectionSettings() {
  const s = readConnectionSettings();
  return {
    host: s.host,
    site: s.site,
    siteId: s.siteId,
    trayMode: s.trayMode,
    siemPort: s.siemPort,
    snapshotMinutes: s.snapshotMinutes,
    groupGuests: s.groupGuests,
    hasApiKey: Boolean(s.apiKey),
  };
}

export function persistConnectionFile(settings) {
  const data = {
    host: settings.host || getSetting("unifi_host", "192.168.1.1"),
    apiKey: settings.apiKey || getSetting("unifi_api_key", ""),
    site: settings.site || getSetting("unifi_site", "default"),
  };
  fs.writeFileSync(settingsFile, `${JSON.stringify(data, null, 2)}\n`);
}

try {
  if (fs.existsSync(settingsFile)) {
    const parsed = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    applyConnectionSettings(parsed);
  }
} catch {
  /* ignore bad settings file */
}

export function saveClients(clients) {
  for (const c of clients) {
    if (!c.mac) continue;
    upsertClient.run(
      c.mac,
      c.id ?? null,
      c.name ?? null,
      c.hostname ?? null,
      c.ip ?? null,
      c.type ?? null,
      c.lastSeen ?? Date.now(),
      c.blocked ? 1 : 0
    );
  }
}

export function saveSamples(ts, tsEnd, rows) {
  for (const r of rows) {
    insertSample.run(ts, tsEnd, r.mac, r.appId, r.catId, r.bytesRx, r.bytesTx, r.activitySeconds);
  }
}

export function saveDpi(apps, cats) {
  for (const a of apps) upsertApp.run(a.id, a.name);
  for (const c of cats) upsertCat.run(c.id, c.name);
}

// Maker and UniFi's first-seen time, kept from the last live device list (UU-C-129) so the
// Devices page can still show them when UniFi cannot be reached.
// fp (UU-C-293): UniFi's fingerprint names {type, family, model} as JSON.
for (const [col, type] of [["vendor", "TEXT"], ["first_seen", "INTEGER"], ["fp", "TEXT"]]) {
  if (!db.prepare(`PRAGMA table_info(clients)`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE clients ADD COLUMN ${col} ${type}`);
}
export function saveClientDetails(list) {
  const up = db.prepare(`UPDATE clients SET vendor = COALESCE(?, vendor), first_seen = COALESCE(?, first_seen), fp = COALESCE(?, fp) WHERE mac = ?`);
  db.exec("BEGIN");
  try {
    for (const d of list) up.run(d.vendor || null, d.firstSeen || null, d.fp ? JSON.stringify(d.fp) : null, d.mac);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Each device's newest client sample and first sample (UU-C-129: stored device list).
export function latestClientSamples() {
  return new Map(
    db
      .prepare(`SELECT s.* FROM client_samples s JOIN (SELECT mac, MAX(ts) ts FROM client_samples GROUP BY mac) m ON s.mac = m.mac AND s.ts = m.ts`)
      .all()
      .map((r) => [r.mac, r])
  );
}
export function firstClientSamples() {
  return new Map(db.prepare(`SELECT mac, MIN(ts) ts FROM client_samples GROUP BY mac`).all().map((r) => [r.mac, r.ts]));
}

// After a rename in UniFi (UU-C-118): the stored name follows at once, including a clear.
export function setStoredClientName(mac, name) {
  const m = String(mac).toLowerCase();
  db.prepare(`INSERT INTO clients (mac, name, last_seen) VALUES (?, ?, ?) ON CONFLICT(mac) DO UPDATE SET name = excluded.name`).run(m, name || null, Date.now());
}

export function listStoredClients() {
  return db.prepare(`SELECT mac, id, name, hostname, ip, type, last_seen AS lastSeen, blocked, vendor, first_seen AS firstSeen, fp FROM clients ORDER BY name COLLATE NOCASE`).all();
}

// UniFi's names that say nothing to a person (UU-C-110). STUN is how FaceTime, WhatsApp, Meet
// and other calls connect, and UniFi files most call traffic under it.
// UniFi's "Wi-Fi Calling" is IPsec-style traffic (UU-C-192): a phone's real calls look like this, and
// so does a work laptop's VPN sending gigabytes, which is why it says both.
const DISPLAY_NAMES = { STUN: "Calls (FaceTime, WhatsApp, Meet…)", "Wi-Fi Calling": "Wi-Fi Calling or VPN (IPsec)" };

// UniFi files some apps under "TopSites-<subject>" buckets that can be wrong: ChatGPT and
// DeepSeek sit in "TopSites-Adult" (UU-C-187). Such a category takes NetLens's own category when
// every app UniFi put in it maps to the same one, else reads "Popular sites (adult)".
function topSitesName(id, name, apps) {
  const m = /^TopSites-(.+)$/i.exec(name);
  if (!m) return name;
  const own = new Set(Object.entries(apps).filter(([appId]) => Number(appId) >> 16 === Number(id)).map(([, n]) => appCategory(n)));
  return own.size === 1 && !own.has(null) ? [...own][0] : `Popular sites (${m[1].toLowerCase()})`;
}

export function dpiMaps() {
  const apps = Object.fromEntries(db.prepare(`SELECT id, name FROM dpi_apps`).all().map((r) => [r.id, DISPLAY_NAMES[r.name] || r.name]));
  const cats = Object.fromEntries(db.prepare(`SELECT id, name FROM dpi_cats`).all().map((r) => [r.id, topSitesName(r.id, r.name, apps)]));
  return { apps, cats };
}

export function querySamples(start, end, mac) {
  if (mac) {
    return db.prepare(
      `SELECT ts, ts_end AS tsEnd, mac, app_id AS appId, cat_id AS catId, bytes_rx AS bytesRx, bytes_tx AS bytesTx, activity_seconds AS activitySeconds
       FROM usage_samples WHERE ts >= ? AND ts < ? AND mac = ?`
    ).all(start, end, mac);
  }
  return db.prepare(
    `SELECT ts, ts_end AS tsEnd, mac, app_id AS appId, cat_id AS catId, bytes_rx AS bytesRx, bytes_tx AS bytesTx, activity_seconds AS activitySeconds
     FROM usage_samples WHERE ts >= ? AND ts < ?`
  ).all(start, end);
}

// Once (UU-C-291): wired speeds already stored are corrected from the switch's port table of the
// same update — a reading on a port that was down is dropped, one that differs from the port's
// speed takes the port's. Returns how many readings changed.
export function fixWiredRatesFromPorts() {
  if (metaGet("wired_rates_from_ports") === "1") return 0;
  const devRows = db.prepare(`SELECT ts, mac, data FROM device_samples WHERE ts IN (SELECT DISTINCT ts FROM client_samples WHERE wired = 1 AND tx_rate IS NOT NULL)`).iterate();
  const ports = new Map();
  for (const r of devRows) {
    let d;
    try {
      d = JSON.parse(r.data || "{}");
    } catch {
      continue;
    }
    for (const p of d.ports || []) if (p.idx != null) ports.set(`${r.ts}|${r.mac}|${p.idx}`, p.up && p.speed ? p.speed * 1000 : null);
  }
  const rows = db.prepare(`SELECT rowid AS id, ts, ap_mac AS apMac, port, tx_rate AS rate FROM client_samples WHERE wired = 1 AND tx_rate IS NOT NULL AND port IS NOT NULL AND ap_mac IS NOT NULL`).all();
  const upd = db.prepare(`UPDATE client_samples SET tx_rate = ? WHERE rowid = ?`);
  let n = 0;
  db.exec("BEGIN");
  try {
    for (const r of rows) {
      const k = `${r.ts}|${r.apMac}|${r.port}`;
      if (!ports.has(k)) continue;
      const v = ports.get(k);
      if (v !== r.rate) {
        upd.run(v, r.id);
        n += 1;
      }
    }
    setMeta.run("wired_rates_from_ports", "1");
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return n;
}

export function metaGet(key) {
  return getMeta.get(key)?.value ?? null;
}

export function metaSet(key, value) {
  setMeta.run(key, String(value));
}

// (Until UU-C-114 the tables alert_events / alert_rules of a long-removed feature were dropped
// here on every start; every install has long since lost them, and the names now belong to
// the new alerts, so the drop is gone.)

export function searchApps(query, limit = 40) {
  if (query) {
    const safe = query.replace(/[%_]/g, "").slice(0, 40);
    return db.prepare(
      `SELECT MAX(id) AS id, name FROM dpi_apps WHERE name LIKE ? COLLATE NOCASE GROUP BY name COLLATE NOCASE ORDER BY name LIMIT ?`
    ).all(`%${safe}%`, limit);
  }
  return db.prepare(`
    SELECT MAX(id) AS id, name FROM dpi_apps
    WHERE name IN ('Youtube','Netflix','Disney+','Hulu','Twitch','TikTok','Instagram','Facebook','Spotify','iTunes/App Store','Amazon Video','HBO Max')
    GROUP BY name COLLATE NOCASE
    ORDER BY name
  `).all();
}

export { db };

const insertSiem = db.prepare(
  `INSERT OR IGNORE INTO siem_events (uid, ts, kind, name, category, mac, data) VALUES (?, ?, ?, ?, ?, ?, ?)`
);
const replaceSiem = db.prepare(
  `INSERT OR REPLACE INTO siem_events (uid, ts, kind, name, category, mac, data) VALUES (?, ?, ?, ?, ?, ?, ?)`
);

export function saveSiemEvents(rows, { replace = false } = {}) {
  let added = 0;
  const stmt = replace ? replaceSiem : insertSiem;
  db.exec("BEGIN");
  try {
    for (const r of rows) {
      added += stmt.run(r.uid, r.ts, r.kind, r.name || null, r.category || null, r.mac || null, JSON.stringify(r.data || {})).changes;
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return added;
}

export function querySiemEvents(start, end, mac) {
  const sql = `SELECT uid, ts, kind, name, category, mac, data FROM siem_events WHERE ts >= ? AND ts < ?${mac ? " AND mac = ?" : ""} ORDER BY ts DESC`;
  return (mac ? db.prepare(sql).all(start, end, mac) : db.prepare(sql).all(start, end)).map((r) => ({
    ...r,
    data: JSON.parse(r.data || "{}"),
  }));
}

// UniFi's System Log entries of one sort (UU-C-325): picked by the database, so a 7-day page does
// not decode every event of every kind to keep a few. Newest first, like querySiemEvents.
export function logEvents(start, end, { mac = null, category = null, has = null } = {}) {
  const where = ["kind = 'log'", "ts >= ?", "ts < ?"];
  const args = [start, end];
  if (mac) {
    where.push("mac = ?");
    args.push(mac);
  }
  if (category) {
    where.push("category LIKE ?");
    args.push(`%${category}%`);
  }
  if (has) {
    where.push("instr(data, ?) > 0");
    args.push(has);
  }
  return db
    .prepare(`SELECT uid, ts, kind, name, category, mac, data FROM siem_events WHERE ${where.join(" AND ")} ORDER BY ts DESC`)
    .all(...args)
    .map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}

// Access point device-log events (UU-C-299): why a device left, DNS timeouts, anomalies — kind
// 'ap' in siem_events, newest first, optionally for one device or category.
export function apEvents(since, before, mac = null, category = null) {
  const where = ["kind = 'ap'", "ts >= ?", "ts < ?"];
  const args = [since, before];
  if (mac) {
    where.push("mac = ?");
    args.push(mac);
  }
  if (category) {
    where.push("category = ?");
    args.push(category);
  }
  return db
    .prepare(`SELECT uid, ts, name, category, mac, data FROM siem_events WHERE ${where.join(" AND ")} ORDER BY ts DESC`)
    .all(...args)
    .map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}

// Gateway problems from its own log (UU-C-304), kind 'gw', newest first.
export function gatewayEvents(since, before) {
  return db
    .prepare(`SELECT uid, ts, name, category, data FROM siem_events WHERE kind = 'gw' AND ts >= ? AND ts < ? ORDER BY ts DESC`)
    .all(since, before)
    .map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}

// Switch port links going down and up (UU-C-311), kind 'sw', oldest first, optionally for one
// switch and port.
export function switchLinks(since, before, swMac = null, port = null) {
  const where = ["kind = 'sw'", "ts >= ?", "ts < ?"];
  const args = [since, before];
  if (swMac) {
    where.push("json_extract(data, '$.swMac') = ?");
    args.push(swMac);
  }
  if (port != null) {
    where.push("json_extract(data, '$.port') = ?");
    args.push(Number(port));
  }
  return db
    .prepare(`SELECT ts, data FROM siem_events WHERE ${where.join(" AND ")} ORDER BY ts`)
    .all(...args)
    .map((r) => ({ ts: r.ts, ...JSON.parse(r.data || "{}") }));
}

// The wired devices last seen on a switch port at or before `at` (UU-C-311), newest first.
export function wiredOnPortAt(swMac, port, at, window = 7 * 86400e3) {
  return db
    .prepare(`SELECT mac, MAX(ts) AS ts FROM client_samples WHERE wired = 1 AND ap_mac = ? AND port = ? AND ts <= ? AND ts > ? GROUP BY mac ORDER BY ts DESC`)
    .all(swMac, Number(port), at, at - window);
}

// Where a wired device was last seen (UU-C-324).
export function lastWiredPlace(mac) {
  return db.prepare(`SELECT ts, ap_mac, port FROM client_samples WHERE mac = ? AND wired = 1 AND port IS NOT NULL ORDER BY ts DESC LIMIT 1`).get(mac) || null;
}

// Each device's newest guesses from UniFi's traffic fingerprinting (UU-C-311), kind 'fp'.
export function latestGuesses(since) {
  const out = new Map();
  const rows = db.prepare(`SELECT mac, MAX(ts) AS ts, data FROM siem_events WHERE kind = 'fp' AND mac IS NOT NULL AND ts >= ? GROUP BY mac`).all(since);
  for (const r of rows) out.set(r.mac, { ts: r.ts, ...JSON.parse(r.data || "{}") });
  return out;
}

// System Log connects / roams / disconnects in [since, before), oldest first, optionally for
// one device — where devices were attached on days NetLens took no samples (UU-C-102).
export function linkEvents(since, before, mac = null) {
  const sql = `SELECT mac, ts, data FROM siem_events WHERE kind = 'log' AND mac IS NOT NULL AND ts >= ? AND ts < ?${mac ? " AND mac = ?" : ""}
    AND json_extract(data, '$.key') GLOB 'CLIENT_*' AND (json_extract(data, '$.key') GLOB '*CONNECTED*' OR json_extract(data, '$.key') GLOB '*ROAMED*') ORDER BY ts`;
  return (mac ? db.prepare(sql).all(since, before, mac) : db.prepare(sql).all(since, before)).map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}

export function siemStats() {
  return db.prepare(`SELECT COUNT(*) AS events, MAX(ts) AS newest, MIN(ts) AS oldest FROM siem_events`).get();
}

export function pruneSiemEvents(before) {
  db.prepare(`DELETE FROM ips_details WHERE ts < ?`).run(before);
  return db.prepare(`DELETE FROM siem_events WHERE ts < ?`).run(before).changes;
}

// Names the SIEM events carry for MACs: client aliases (e.g. Unraid containers) and the
// UniFi switches/APs/gateway they connected through. Recent events win.
export function siemNamesByMac(limit = 5000) {
  const rows = db.prepare(`SELECT mac, data FROM siem_events WHERE kind = 'cef' ORDER BY ts DESC LIMIT ?`).all(limit);
  const out = new Map();
  for (const r of rows) {
    const d = JSON.parse(r.data || "{}");
    const pairs = [
      [r.mac, d.clientAlias || d.clientHostname],
      [String(d.lastConnectedToDeviceMac || "").toLowerCase(), d.lastConnectedToDeviceName],
    ];
    for (const [m, n] of pairs) if (m && n && !out.has(m)) out.set(m, n);
  }
  return out;
}

// History that travels in an export (UU-C-066). Never settings: the API key and the login
// password stay with the installation that owns them.
export const HISTORY_TABLES = ["clients", "siem_events", "ips_details", "daily_device", "client_samples", "device_samples", "wan_samples"];

// Security events (IPS threats and firewall blocks) from the last `sinceMs` without their
// connection detail yet, oldest first; ones looked up and not found are retried at most hourly,
// and ones saved in an older detail format are read again while the console still has them.
export function pendingIpsLookups(sinceMs, limit = 20, now = Date.now(), version = 2) {
  return db
    .prepare(
      `SELECT e.uid, e.ts, e.data FROM siem_events e LEFT JOIN ips_details d ON d.uid = e.uid
       WHERE e.kind = 'log' AND e.ts >= ?
         AND (e.data LIKE '%"key":"THREAT_%' OR e.data LIKE '%"key":"TRAFFIC_BLOCKED%')
         AND (d.uid IS NULL OR (d.found = 0 AND d.checked_at < ?) OR (d.found = 1 AND d.data NOT LIKE ?))
       ORDER BY e.ts LIMIT ?`
    )
    .all(sinceMs, now - 3600000, `%"v":${version}%`, limit)
    .map((r) => ({ uid: r.uid, ts: r.ts, data: JSON.parse(r.data || "{}") }));
}

export function saveIpsDetail(uid, ts, detail, now = Date.now()) {
  db.prepare(
    `INSERT INTO ips_details (uid, ts, found, data, checked_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(uid) DO UPDATE SET found = excluded.found, data = excluded.data, checked_at = excluded.checked_at`
  ).run(uid, ts, detail ? 1 : 0, detail ? JSON.stringify(detail) : null, now);
}

export function ipsDetails(start, end) {
  return new Map(
    db.prepare(`SELECT uid, data FROM ips_details WHERE found = 1 AND ts >= ? AND ts < ?`).all(start, end).map((r) => [r.uid, JSON.parse(r.data)])
  );
}

export function* exportTable(name, chunk = 5000) {
  if (!HISTORY_TABLES.includes(name)) throw new Error(`not exportable: ${name}`);
  let rows = [];
  for (const row of db.prepare(`SELECT * FROM ${name}`).iterate()) {
    rows.push(row);
    if (rows.length >= chunk) {
      yield rows;
      rows = [];
    }
  }
  if (rows.length) yield rows;
}

// Rows already present (same primary key) are left alone. Columns are taken from the
// table itself, never from the file, so a crafted file cannot name a column.
export function importRows(name, rows) {
  if (!HISTORY_TABLES.includes(name)) return 0;
  const cols = db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name);
  const ins = db.prepare(`INSERT OR IGNORE INTO ${name} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
  let added = 0;
  db.exec("BEGIN");
  try {
    for (const r of rows || []) {
      if (!r || typeof r !== "object") continue;
      const vals = cols.map((c) => {
        const v = r[c];
        if (typeof v === "boolean") return v ? 1 : 0;
        return typeof v === "number" || typeof v === "string" ? v : null;
      });
      added += Number(ins.run(...vals).changes);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return added;
}

// Devices this installation first sampled at or after `since` (UU-C-087: "new device"
// findings). Nothing until the installation has a day of history, or every device of a fresh
// install would count as new.
export function firstSeenSince(since) {
  const first = db.prepare(`SELECT MIN(ts) t FROM client_samples`).get()?.t;
  if (!first || first > since - 24 * 3600e3) return [];
  // The new devices from the (mac, ts) index alone, then the wired flag for just those: asking for
  // MAX(wired) in one query read every sample of 90 days (2 s on the owner's server, UU-C-217).
  const wiredOf = db.prepare(`SELECT MAX(wired) wired FROM client_samples WHERE mac = ?`);
  return db
    .prepare(`SELECT mac, MIN(ts) ts FROM client_samples GROUP BY mac HAVING MIN(ts) >= ?`)
    .all(since)
    .map((r) => ({ mac: r.mac, ts: r.ts, wired: wiredOf.get(r.mac).wired }));
}

export function saveLocalNames(source, pairs, ts = Date.now()) {
  db.exec("BEGIN");
  try {
    db.prepare(`DELETE FROM local_names WHERE source = ?`).run(source);
    const ins = db.prepare(`INSERT INTO local_names (key, name, source, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(source, key) DO NOTHING`);
    for (const [key, name] of pairs) ins.run(key, name, source, ts);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function localNames() {
  // A UniFi device's own name wins over a client record for the same address.
  const out = new Map();
  for (const r of db.prepare(`SELECT key, name FROM local_names ORDER BY source = 'device' DESC`).all()) if (!out.has(r.key)) out.set(r.key, r.name);
  return out;
}

export function newestSiemTs(kind) {
  return db.prepare(`SELECT MAX(ts) AS ts FROM siem_events WHERE kind = ?`).get(kind)?.ts || null;
}

export function oldestSiemTs(kind) {
  return db.prepare(`SELECT MIN(ts) AS ts FROM siem_events WHERE kind = ?`).get(kind)?.ts || null;
}

// ---- live samples (UU-C-056) ---------------------------------------------------------

// The switch port of a wired client (UU-C-078); added in place to databases made before it.
if (!db.prepare(`PRAGMA table_info(client_samples)`).all().some((c) => c.name === "port")) {
  db.exec(`ALTER TABLE client_samples ADD COLUMN port INTEGER`);
}
if (!db.prepare(`PRAGMA table_info(client_samples)`).all().some((c) => c.name === "uptime")) {
  db.exec(`ALTER TABLE client_samples ADD COLUMN uptime INTEGER`);
}
// The client's IP address at that sample (UU-C-104).
if (!db.prepare(`PRAGMA table_info(client_samples)`).all().some((c) => c.name === "ip")) {
  db.exec(`ALTER TABLE client_samples ADD COLUMN ip TEXT`);
}
const insClient = db.prepare(`INSERT OR REPLACE INTO client_samples
  (ts, mac, wired, ap_mac, radio, channel, width, essid, signal, noise, tx_rate, rx_rate, satisfaction, tx_retries, tx_attempts, port, uptime, ip)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const insDevice = db.prepare(`INSERT OR REPLACE INTO device_samples
  (ts, mac, name, type, model, state, cpu, mem, temp, uptime, clients, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const insWan = db.prepare(`INSERT OR REPLACE INTO wan_samples
  (ts, status, isp, latency, availability, drops, rx_rate, tx_rate, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);

export function saveLiveSamples({ clients = [], devices = [], wan = null }) {
  db.exec("BEGIN");
  try {
    for (const c of clients) {
      insClient.run(c.ts, c.mac, c.wired ? 1 : 0, c.apMac, c.radio, c.channel, c.width, c.essid, c.signal, c.noise, c.txRate, c.rxRate, c.satisfaction, c.txRetries, c.txAttempts, c.port ?? null, c.uptime ?? null, c.ip ?? null);
    }
    for (const d of devices) {
      insDevice.run(d.ts, d.mac, d.name, d.type, d.model, d.state, d.cpu, d.mem, d.temp, d.uptime, d.clients, JSON.stringify(d.data || {}));
    }
    if (wan) insWan.run(wan.ts, wan.status, wan.isp, wan.latency, wan.availability, wan.drops, wan.rxRate, wan.txRate, JSON.stringify(wan.data || {}));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function pruneLiveSamples(before) {
  for (const t of ["client_samples", "device_samples", "wan_samples", "wan_engine", "rf_scans"]) db.prepare(`DELETE FROM ${t} WHERE ts < ?`).run(before);
}

export function saveRfScan(rows) {
  if (!rows.length) return 0;
  const st = db.prepare(`INSERT OR IGNORE INTO rf_scans (ts, mac, radio, channel, width, util, interf) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  let n = 0;
  db.exec("BEGIN");
  try {
    for (const r of rows) n += st.run(r.ts, r.mac, r.radio, r.channel, r.width, r.util, r.interf).changes;
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return n;
}

export function rfScansSince(since) {
  return db.prepare(`SELECT ts, mac, radio, channel, width, util, interf FROM rf_scans WHERE ts >= ? ORDER BY ts`).all(since);
}

export function saveWanEngine(rows) {
  if (!rows.length) return;
  const st = db.prepare(`INSERT OR REPLACE INTO wan_engine (ts, duration, rx_max, tx_max, rx_bytes, tx_bytes, latency, latency_max, availability) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.exec("BEGIN");
  try {
    for (const r of rows) st.run(r.ts, r.duration, r.rxMax, r.txMax, r.rxBytes, r.txBytes, r.latency, r.latencyMax, r.availability);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Wi-Fi devices seen on 5 or 6 GHz since `since` (UU-C-239): one on 2.4 GHz now can use more.
export function fasterBandSeen(macs, since) {
  if (!macs.length) return new Map();
  const rows = db
    .prepare(`SELECT mac, MAX(ts) AS ts FROM client_samples WHERE mac IN (${macs.map(() => "?").join(", ")}) AND wired = 0 AND radio IN ('na', '6e', '11be') AND ts >= ? GROUP BY mac`)
    .all(...macs, since);
  return new Map(rows.map((r) => [r.mac, r.ts]));
}

export function wanEngineIn(start, end) {
  return db
    .prepare(`SELECT ts, duration, rx_max AS rxMax, tx_max AS txMax, rx_bytes AS rxBytes, tx_bytes AS txBytes, latency, latency_max AS latencyMax, availability FROM wan_engine WHERE ts >= ? AND ts < ? ORDER BY ts`)
    .all(start, end);
}

export function queryClientSamples(start, end, mac) {
  const sql = `SELECT * FROM client_samples WHERE ts >= ? AND ts < ?${mac ? " AND mac = ?" : ""} ORDER BY ts`;
  return mac ? db.prepare(sql).all(start, end, mac) : db.prepare(sql).all(start, end);
}

// Each wired device's fastest link since `since`, in Mbps (UU-C-189): a device that never linked
// faster than it does now is at its usual speed, not on a bad cable.
export function fastestWiredLinks(macs, since) {
  if (!macs.length) return new Map();
  // A speed seen fewer than 3 times is a reading taken while a cable moved between ports (UU-C-247).
  const rows = db
    .prepare(`SELECT mac, MAX(rate) AS rate FROM (SELECT mac, tx_rate AS rate FROM client_samples WHERE mac IN (${macs.map(() => "?").join(", ")}) AND wired = 1 AND ts >= ? AND tx_rate IS NOT NULL GROUP BY mac, tx_rate HAVING COUNT(*) >= 3) GROUP BY mac`)
    .all(...macs, since);
  return new Map(rows.filter((r) => r.rate != null).map((r) => [r.mac, Math.round(r.rate / 1000)]));
}

// The last exact place of each wired device (UU-C-168): its newest sample since `since` on a
// real port — not on a link to another UniFi device (`uplinkKeys`: "<parentMac>|<port>").
// `until`: only places recorded by then (a map of the past must not use later ones, UU-C-213).
export function lastExactPlaces(macs, since, uplinkKeys, until = Number.MAX_SAFE_INTEGER) {
  const out = new Map();
  if (!macs.length) return out;
  const rows = db
    .prepare(
      `SELECT mac, ap_mac AS apMac, port, ts FROM client_samples
       WHERE mac IN (${macs.map(() => "?").join(",")}) AND wired = 1 AND port IS NOT NULL AND ap_mac IS NOT NULL AND ts >= ? AND ts <= ?
       ORDER BY ts DESC`
    )
    .all(...macs, since, until);
  for (const r of rows) {
    if (out.has(r.mac) || uplinkKeys.has(`${r.apMac}|${r.port}`)) continue;
    out.set(r.mac, { apMac: r.apMac, port: r.port, ts: r.ts });
  }
  return out;
}

export function queryDeviceSamples(start, end) {
  return db.prepare(`SELECT * FROM device_samples WHERE ts >= ? AND ts < ? ORDER BY ts`).all(start, end).map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}

// Each access point radio's channel width over time (UU-C-323), for "Did it help?".
export function radioWidths(since) {
  return db
    .prepare(`SELECT d.ts, d.mac, json_extract(r.value, '$.radio') AS radio, json_extract(r.value, '$.width') AS width FROM device_samples d, json_each(d.data, '$.radios') r WHERE d.type = 'uap' AND d.ts >= ? ORDER BY d.ts`)
    .all(since);
}
// Devices that used these access points on this radio, the longest first.
export function radioUsers(aps, radio, start, end) {
  return db
    .prepare(`SELECT mac FROM client_samples WHERE wired = 0 AND radio = ? AND ap_mac IN (${aps.map(() => "?").join(", ")}) AND ts >= ? AND ts < ? GROUP BY mac HAVING COUNT(*) >= 60 ORDER BY COUNT(*) DESC`)
    .all(radio, ...aps, start, end)
    .map((r) => r.mac);
}

// The equipment's own record, light (UU-C-248): state, uptime and firmware per sample, without
// parsing each sample's JSON, so a 90-day Overview can list restarts, outages and updates.
export function equipmentTrail(start, end) {
  return db
    .prepare(`SELECT ts, mac, name, model, type, state, uptime, json_extract(data, '$.firmware') AS fw, json_extract(data, '$.version') AS version FROM device_samples WHERE ts >= ? AND ts < ? ORDER BY mac, ts`)
    .all(start, end);
}

// Who was on a switch's or gateway's ports (UU-C-248): its wired clients' samples, and the
// equipment whose uplink names it.
export function wiredSamplesOn(apMac, start, end) {
  return db.prepare(`SELECT ts, mac, port, uptime FROM client_samples WHERE ap_mac = ? AND wired = 1 AND port IS NOT NULL AND ts >= ? AND ts < ? ORDER BY ts`).all(apMac, start, end);
}
export function uplinksTo(name, start, end) {
  return db
    .prepare(`SELECT ts, mac, json_extract(data, '$.uplink.port') AS port FROM device_samples WHERE json_extract(data, '$.uplink.device') = ? AND ts >= ? AND ts < ? ORDER BY ts`)
    .all(name, start, end);
}
// One device's wired places over time (UU-C-248).
export function wiredPlacesOf(mac, start, end) {
  return db.prepare(`SELECT ts, ap_mac AS apMac, port, ip FROM client_samples WHERE mac = ? AND wired = 1 AND ts >= ? AND ts < ? ORDER BY ts`).all(mac, start, end);
}

export function queryDeviceSamplesOf(mac, start, end) {
  return db.prepare(`SELECT * FROM device_samples WHERE mac = ? AND ts >= ? AND ts < ? ORDER BY ts`).all(mac, start, end).map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}

export function queryWanSamples(start, end) {
  return db.prepare(`SELECT * FROM wan_samples WHERE ts >= ? AND ts < ? ORDER BY ts`).all(start, end).map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}

export function latestDeviceSamples() {
  return db.prepare(`SELECT d.* FROM device_samples d JOIN (SELECT mac, MAX(ts) ts FROM device_samples GROUP BY mac) m ON d.mac = m.mac AND d.ts = m.ts`).all().map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}

// The public IP over time (UU-C-176): one run per address, from the WAN samples (90 days).
export function publicIpRuns(since) {
  const runs = [];
  const rows = db.prepare(`SELECT ts, json_extract(data, '$.ip') AS ip FROM wan_samples WHERE ts >= ? AND json_extract(data, '$.ip') IS NOT NULL ORDER BY ts`).all(since);
  for (const r of rows) {
    const last = runs[runs.length - 1];
    if (last && last.ip === r.ip) last.to = r.ts;
    else runs.push({ ip: r.ip, from: r.ts, to: r.ts });
  }
  return runs;
}

export function latestWanSample() {
  const r = db.prepare(`SELECT * FROM wan_samples ORDER BY ts DESC LIMIT 1`).get();
  return r ? { ...r, data: JSON.parse(r.data || "{}") } : null;
}

// The network as it was at `at` (UU-C-213): each switch, access point and gateway's newest
// sample at or before it, and the internet line's, within `window` (two missed updates).
export function deviceSamplesAt(at, window = 30 * 60e3) {
  return db
    .prepare(`SELECT d.* FROM device_samples d JOIN (SELECT mac, MAX(ts) ts FROM device_samples WHERE ts <= ? AND ts > ? GROUP BY mac) m ON d.mac = m.mac AND d.ts = m.ts`)
    .all(at, at - window)
    .map((r) => ({ ...r, data: JSON.parse(r.data || "{}") }));
}
export function wanSampleAt(at, window = 30 * 60e3) {
  const r = db.prepare(`SELECT * FROM wan_samples WHERE ts <= ? AND ts > ? ORDER BY ts DESC LIMIT 1`).get(at, at - window);
  return r ? { ...r, data: JSON.parse(r.data || "{}") } : null;
}
// The internet line over a period (UU-C-213), oldest first.
export function wanSamplesIn(start, end) {
  return db.prepare(`SELECT ts, status, latency, availability, rx_rate AS rxRate, tx_rate AS txRate, json_extract(data, '$.ip') AS ip FROM wan_samples WHERE ts >= ? AND ts < ? ORDER BY ts`).all(start, end);
}
// Devices seen at each update in a period, Wi-Fi and wired (UU-C-213).
export function clientCountsIn(start, end) {
  return db.prepare(`SELECT ts, COUNT(*) AS n, SUM(wired) AS wired FROM client_samples WHERE ts >= ? AND ts < ? GROUP BY ts ORDER BY ts`).all(start, end);
}
// Switches, access points and the gateway with any sample in a period (UU-C-213).
export function deviceMacsIn(start, end) {
  return db.prepare(`SELECT mac, MAX(ts) AS ts FROM device_samples WHERE ts >= ? AND ts < ? GROUP BY mac`).all(start, end).map((r) => r.mac);
}

export function firstClientSampleTs() {
  return db.prepare(`SELECT MIN(ts) AS ts FROM client_samples`).get()?.ts || null;
}

// ---- UniFi daily per-device totals (UU-C-057) ------------------------------------------

const upDaily = db.prepare(`INSERT OR REPLACE INTO daily_device (day, mac, rx, tx) VALUES (?, ?, ?, ?)`);

export function saveDailyDevice(rows) {
  db.exec("BEGIN");
  try {
    for (const r of rows) upDaily.run(r.day, r.mac, r.rx, r.tx);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Daily totals from Network 11's statistics engine (UU-C-231): a day's total only ever grows. The
// upgrade day holds UniFi's old total from before the upgrade and the engine's from after it;
// neither is the whole day, and the larger is the better estimate.
const upDailyMax = db.prepare(`INSERT INTO daily_device (day, mac, rx, tx) VALUES (?, ?, ?, ?) ON CONFLICT(day, mac) DO UPDATE SET rx = MAX(COALESCE(rx, 0), excluded.rx), tx = MAX(COALESCE(tx, 0), excluded.tx)`);
export function saveDailyDeviceMax(rows) {
  db.exec("BEGIN");
  try {
    for (const r of rows) upDailyMax.run(r.day, r.mac, r.rx, r.tx);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Only for days that have no totals at all.
export function saveDailyDeviceNew(rows) {
  const have = new Set(db.prepare(`SELECT DISTINCT day FROM daily_device`).all().map((r) => r.day));
  saveDailyDevice(rows.filter((r) => !have.has(r.day)));
}

// A day's totals put right afterwards: these replace whatever was there.
export function replaceDailyDevice(day, rows) {
  db.prepare(`DELETE FROM daily_device WHERE day = ?`).run(day);
  saveDailyDevice(rows.map((r) => ({ ...r, day })));
}

export function queryDailyDevice(firstDay, lastDay, mac) {
  const sql = `SELECT day, mac, rx, tx FROM daily_device WHERE day >= ? AND day <= ?${mac ? " AND mac = ?" : ""}`;
  return mac ? db.prepare(sql).all(firstDay, lastDay, mac) : db.prepare(sql).all(firstDay, lastDay);
}

export function pruneDailyDevice(beforeDay) {
  db.prepare(`DELETE FROM daily_device WHERE day < ?`).run(beforeDay);
}

// ---- alerts (UU-C-114) ---------------------------------------------------------------------
const ruleRow = (r) => ({
  id: r.id,
  mac: r.mac,
  macLabel: r.mac_label,
  app: r.app,
  appLabel: r.app_label,
  cat: r.cat,
  catLabel: r.cat_label,
  metric: r.metric,
  limit: r.limit_value,
  enabled: Boolean(r.enabled),
  createdAt: r.created_at,
});

export function listAlertRules() {
  return db.prepare(`SELECT * FROM alert_rules ORDER BY id`).all().map(ruleRow);
}

export function addAlertRule(r) {
  const info = db
    .prepare(`INSERT INTO alert_rules (mac, mac_label, app, app_label, cat, cat_label, metric, limit_value, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
    .run(r.mac || null, r.macLabel || null, r.app || null, r.appLabel || null, r.cat || null, r.catLabel || null, r.metric, r.limit, Date.now());
  return Number(info.lastInsertRowid);
}

export function setAlertRuleEnabled(id, enabled) {
  return db.prepare(`UPDATE alert_rules SET enabled = ? WHERE id = ?`).run(enabled ? 1 : 0, id).changes;
}

export function deleteAlertRule(id) {
  db.prepare(`DELETE FROM alert_events WHERE rule_id = ?`).run(id);
  return db.prepare(`DELETE FROM alert_rules WHERE id = ?`).run(id).changes;
}

// Once per rule per day; a later, higher reading the same day does not fire again.
export function recordAlertEvent(ruleId, day, value, firedAt) {
  return db.prepare(`INSERT OR IGNORE INTO alert_events (rule_id, day, value, fired_at) VALUES (?, ?, ?, ?)`).run(ruleId, day, Math.round(value), firedAt).changes;
}

export function alertEvents(sinceDay) {
  return db
    .prepare(`SELECT rule_id AS ruleId, day, value, fired_at AS firedAt FROM alert_events WHERE day >= ? ORDER BY fired_at DESC`)
    .all(sinceDay);
}

// ---- presence (UU-C-124) -------------------------------------------------------------------
const presenceNowRow = (r) => r && { mac: r.mac, state: r.state, since: r.since, checkedAt: r.checked_at, ip: r.ip, method: r.method, verify: r.verify };

export function presenceNow() {
  return new Map(db.prepare(`SELECT * FROM presence_now`).all().map((r) => [r.mac, presenceNowRow(r)]));
}

// Writes the current state; a change of state also goes into the log. Returns true on change.
export function savePresence(mac, state, { ts, ip = null, method = null, verify = null }) {
  const cur = db.prepare(`SELECT state FROM presence_now WHERE mac = ?`).get(mac);
  const changed = !cur || cur.state !== state;
  if (changed) {
    db.prepare(`INSERT OR REPLACE INTO presence_now (mac, state, since, checked_at, ip, method, verify) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(mac, state, ts, ts, ip, method, verify);
    db.prepare(`INSERT OR IGNORE INTO presence_log (mac, ts, state, method) VALUES (?, ?, ?, ?)`).run(mac, ts, state, method);
  } else {
    db.prepare(`UPDATE presence_now SET checked_at = ?, ip = ?, method = ?, verify = ? WHERE mac = ?`).run(ts, ip, method, verify, mac);
  }
  return changed;
}

export function presenceLog(mac, since) {
  return db.prepare(`SELECT ts, state, method FROM presence_log WHERE mac = ? AND ts >= ? ORDER BY ts`).all(String(mac).toLowerCase(), since);
}

// Wi-Fi join attempts (UU-C-146). A re-read replaces a row's count with the fresh one.
export function saveWifiJoins(rows) {
  const up = db.prepare(
    `INSERT INTO wifi_joins (mac, ts, ap, result, stage, latency_ms, n) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(mac, ts, ap, result) DO UPDATE SET n = excluded.n, stage = excluded.stage, latency_ms = excluded.latency_ms`
  );
  db.exec("BEGIN");
  try {
    for (const r of rows) up.run(r.mac, r.ts, r.ap || "", r.result, r.stage, r.latencyMs, r.n);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function wifiJoins(from, to, mac = null) {
  const sql = `SELECT mac, ts, ap, result, stage, latency_ms AS latencyMs, n FROM wifi_joins WHERE ts >= ? AND ts < ?${mac ? " AND mac = ?" : ""}`;
  return db.prepare(sql).all(from, to, ...(mac ? [mac] : []));
}

export function newestWifiJoin() {
  return db.prepare(`SELECT MAX(ts) AS t FROM wifi_joins`).get()?.t || null;
}

export function pruneWifiJoins(before) {
  db.prepare(`DELETE FROM wifi_joins WHERE ts < ?`).run(before);
}

// Watched-site addresses (UU-C-135).
export function saveWatchIps(rows, ts) {
  const up = db.prepare(
    `INSERT INTO watch_ips (ip, domain, category, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(ip, domain) DO UPDATE SET last_seen = excluded.last_seen, category = excluded.category`
  );
  db.exec("BEGIN");
  try {
    for (const r of rows) up.run(r.ip, r.domain, r.category, ts, ts);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function watchIps() {
  return db.prepare(`SELECT ip, domain, category, first_seen AS firstSeen, last_seen AS lastSeen FROM watch_ips`).all();
}

export function pruneWatchIps(before) {
  db.prepare(`DELETE FROM watch_ips WHERE last_seen < ?`).run(before);
}

export function prunePresence(before) {
  db.prepare(`DELETE FROM presence_log WHERE ts < ?`).run(before);
}

// Shutdown (UU-C-142): fold the WAL into the database file and close it.
export function close() {
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    /* closing anyway */
  }
  db.close();
}
