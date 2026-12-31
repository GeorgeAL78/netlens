import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { databaseDir } from "./paths.js";
import { logError } from "./log.js";
import { destinationsParallel } from "./destpool.js";
import { parentPort } from "node:worker_threads";
import { VIEW_WORKER, readOnlyIfView } from "./role.js";
import { savedWindow } from "./destcore.js";

// Connection records (flows) live here, not in the day JSON files (UU-C-062). They were
// ~90% of each 35-40 MB day file and all of them sat in memory; a report now reads only
// what it needs. Own file, so it can grow, be vacuumed or be deleted without touching
// settings and history in unifi-usage.db.
//
// A day is always written whole (replace), in the order the cache built it: `seq` is the
// row's index in that day. Reads return rows in (day, seq) order, so every tie-break the
// report had over the in-memory arrays is kept exactly.
const FLOWS_FILE = path.join(databaseDir, "flows.db");
const db = readOnlyIfView(new DatabaseSync(FLOWS_FILE, { readOnly: VIEW_WORKER }));
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA synchronous = NORMAL");
db.exec("PRAGMA cache_size = -32768"); // as in db.js (UU-C-349)
db.exec(`
  CREATE TABLE IF NOT EXISTS flows (
    day TEXT NOT NULL,
    seq INTEGER NOT NULL,
    t INTEGER NOT NULL,
    t_end INTEGER,
    mac TEXT NOT NULL,
    app TEXT,
    category TEXT,
    domain TEXT,
    bytes INTEGER,
    rx INTEGER,
    tx INTEGER,
    service TEXT,
    action TEXT,
    kind TEXT,
    confidence TEXT,
    source TEXT,
    ip TEXT,
    id TEXT,
    PRIMARY KEY (day, seq)
  ) WITHOUT ROWID;
  -- Covers the per-session destination lookup, so it never touches the table itself.
  CREATE INDEX IF NOT EXISTS flows_dest ON flows (mac, t, day, seq, domain, bytes);
  CREATE INDEX IF NOT EXISTS flows_t ON flows (t);
  CREATE INDEX IF NOT EXISTS flows_app ON flows (app, day);
  -- Per day x app x category x device bytes, rebuilt with the day. "Local network" rows
  -- keep their destination, because the report names those from the client list.
  -- first_seq is where the group first appears, for first-seen ordering.
  CREATE TABLE IF NOT EXISTS flow_groups (
    day TEXT NOT NULL,
    app TEXT,
    category TEXT,
    mac TEXT,
    ldomain TEXT,
    bytes INTEGER NOT NULL,
    first_seq INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS flow_groups_day ON flow_groups (day, mac);
  -- Per day x destination x device, for the Sites page (UU-C-136): 30 days x all devices read
  -- ~10x fewer rows than the flows themselves. flow_site_days marks the days built.
  CREATE TABLE IF NOT EXISTS flow_sites (
    day TEXT NOT NULL,
    domain TEXT,
    app TEXT,
    category TEXT,
    mac TEXT,
    ip TEXT,
    n INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    first INTEGER,
    last INTEGER
  );
  CREATE INDEX IF NOT EXISTS flow_sites_day ON flow_sites (day, mac);
  CREATE TABLE IF NOT EXISTS flow_site_days (day TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS flow_days (
    day TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    classifier INTEGER NOT NULL
  );
  -- What a finished session talked to, worked out once (UU-C-343). stamp names the version of
  -- the days it was read from (savedWindow in destcore.js): a day written again makes it stale.
  CREATE TABLE IF NOT EXISTS session_dests (
    mac TEXT NOT NULL,
    t0 INTEGER NOT NULL,
    t1 INTEGER NOT NULL,
    day TEXT NOT NULL,
    stamp TEXT NOT NULL,
    top TEXT NOT NULL,
    PRIMARY KEY (mac, t0, t1)
  ) WITHOUT ROWID;
`);
// Set each time a day is written, always higher than before (UU-C-343).
if (!db.prepare(`PRAGMA table_info(flow_days)`).all().some((c) => c.name === "rev")) db.exec(`ALTER TABLE flow_days ADD COLUMN rev INTEGER NOT NULL DEFAULT 0`);

// The rule that blocked a connection (UU-C-148): "Block YouTube on Kids Wi-Fi", "Ad Blocking"…
// Added to an existing flows.db in place; rows stored before have none.
if (!db.prepare(`PRAGMA table_info(flows)`).all().some((c) => c.name === "policy")) db.exec(`ALTER TABLE flows ADD COLUMN policy TEXT`);
db.exec(`CREATE INDEX IF NOT EXISTS flows_blocked ON flows (day, t) WHERE action = 'blocked'`);
// An early build named connection-tracking blocks "CONNTRACK"; they are UniFi's invalid-traffic rule.
db.exec(`UPDATE flows SET policy = 'Block Invalid Traffic' WHERE action = 'blocked' AND policy = 'CONNTRACK'`);

// Down and up per group and site (UU-C-191). The summaries of existing days are rebuilt a day at a
// time, in the background and on first use, by ensureSummaries.
const hasSplit = (table) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === "down");
const splitAdded = !hasSplit("flow_sites") || !hasSplit("flow_groups");
for (const table of ["flow_sites", "flow_groups"]) if (!hasSplit(table)) db.exec(`ALTER TABLE ${table} ADD COLUMN down INTEGER; ALTER TABLE ${table} ADD COLUMN up INTEGER`);
if (splitAdded) db.exec(`DELETE FROM flow_site_days`);
// In the Sites page's own order and with all it reads (UU-C-346): a long period is added up in one
// pass, without sorting. After the columns above, which an older flows.db gets only there.
db.exec(`CREATE INDEX IF NOT EXISTS flow_sites_site ON flow_sites (domain, app, category, mac, day, ip, n, bytes, first, last, down, up)`);

// When connection records turned round (UU-C-365, direction.js): each row is a moment from which
// they count the other way. The `flows` columns keep the record's own view, whatever it was; every
// reader and writer goes through the flips, so finding one later rewrites nothing.
db.exec(`CREATE TABLE IF NOT EXISTS flow_flips (at INTEGER PRIMARY KEY)`);
// A whole day summarised before its flip was known is read with down and up exchanged.
if (!db.prepare(`PRAGMA table_info(flow_site_days)`).all().some((c) => c.name === "swap")) db.exec(`ALTER TABLE flow_site_days ADD COLUMN swap INTEGER NOT NULL DEFAULT 0`);
const TURNED = `(SELECT COUNT(*) FROM flow_flips WHERE at <= t) % 2`;
const DOWN = `CASE WHEN ${TURNED} THEN rx ELSE tx END`;
const UP = `CASE WHEN ${TURNED} THEN tx ELSE rx END`;
const SWAPPED = `day IN (SELECT day FROM flow_site_days WHERE swap = 1)`;
const S_DOWN = `CASE WHEN ${SWAPPED} THEN up ELSE down END`;
const S_UP = `CASE WHEN ${SWAPPED} THEN down ELSE up END`;

let flips = { at: 0, list: [] };
export function flipsKnown() {
  const now = Date.now();
  if (now - flips.at > 1000) flips = { at: now, list: db.prepare(`SELECT at FROM flow_flips ORDER BY at`).all().map((r) => r.at) };
  return flips.list;
}
// Whether a record that began at `t` counts from the device (rx = what it received).
export const turned = (t) => flipsKnown().filter((at) => at <= t).length % 2 === 1;

const COLS = ["t", "tEnd", "mac", "app", "category", "domain", "bytes", "bytesRx", "bytesTx", "service", "action", "kind", "confidence", "source", "ip", "id", "policy"];
const insertFlow = db.prepare(
  // The columns keep the connection record's own view (UU-C-191): rx is what the device sent, so
  // a row's bytesTx goes there; the other way round after a flip (`stored`).
  `INSERT INTO flows (day, seq, t, t_end, mac, app, category, domain, bytes, tx, rx, service, action, kind, confidence, source, ip, id, policy)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
const deleteDayFlows = db.prepare(`DELETE FROM flows WHERE day = ?`);
const deleteDayGroups = db.prepare(`DELETE FROM flow_groups WHERE day = ?`);
const deleteOldDests = db.prepare(`DELETE FROM session_dests WHERE day <= ?`);
const deleteDayMeta = db.prepare(`DELETE FROM flow_days WHERE day = ?`);
const deleteDaySites = db.prepare(`DELETE FROM flow_sites WHERE day = ?`);
const deleteDaySiteMark = db.prepare(`DELETE FROM flow_site_days WHERE day = ?`);
const buildSites = db.prepare(`
  INSERT INTO flow_sites (day, domain, app, category, mac, ip, n, bytes, first, last, down, up)
  SELECT day, domain, app, category, mac, MAX(ip), COUNT(*), COALESCE(SUM(bytes), 0),
         MIN(CASE WHEN t > 0 THEN t END), MAX(t), COALESCE(SUM(${DOWN}), 0), COALESCE(SUM(${UP}), 0)
  FROM flows WHERE day = ? GROUP BY domain, app, category, mac`);
const markSites = db.prepare(`INSERT OR REPLACE INTO flow_site_days (day) VALUES (?)`);
const siteDaysBuilt = () => new Set(db.prepare(`SELECT day FROM flow_site_days`).all().map((r) => r.day));

function rebuildSites(day) {
  deleteDaySites.run(day);
  buildSites.run(day);
  markSites.run(day);
}
const buildGroups = db.prepare(`
  INSERT INTO flow_groups (day, app, category, mac, ldomain, bytes, first_seq, down, up)
  SELECT day, app, category, mac, CASE WHEN app = 'Local network' THEN domain END AS ld,
         COALESCE(SUM(bytes), 0), MIN(seq), COALESCE(SUM(${DOWN}), 0), COALESCE(SUM(${UP}), 0)
  FROM flows WHERE day = ? GROUP BY app, category, mac, ld`);
// New connections of an open day added to its summaries (UU-C-346): the same rows a rebuild gives,
// without reading the whole day again and writing its thousands of rows anew at every update.
const newSites = db.prepare(`
  SELECT domain, app, category, mac, MAX(ip) AS ip, COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes,
         MIN(CASE WHEN t > 0 THEN t END) AS first, MAX(t) AS last, COALESCE(SUM(${DOWN}), 0) AS down, COALESCE(SUM(${UP}), 0) AS up
  FROM flows WHERE day = ? AND seq >= ? GROUP BY domain, app, category, mac`);
const addToSite = db.prepare(`
  UPDATE flow_sites SET ip = COALESCE(MAX(ip, :ip), ip, :ip), n = n + :n, bytes = bytes + :bytes,
         first = COALESCE(MIN(first, :first), first, :first), last = MAX(last, :last), down = down + :down, up = up + :up
  WHERE domain IS :domain AND app IS :app AND category IS :category AND mac = :mac AND day = :day`);
const insertSite = db.prepare(`
  INSERT INTO flow_sites (day, domain, app, category, mac, ip, n, bytes, first, last, down, up)
  VALUES (:day, :domain, :app, :category, :mac, :ip, :n, :bytes, :first, :last, :down, :up)`);
const newGroups = db.prepare(`
  SELECT app, category, mac, CASE WHEN app = 'Local network' THEN domain END AS ld,
         COALESCE(SUM(bytes), 0) AS bytes, MIN(seq) AS firstSeq, COALESCE(SUM(${DOWN}), 0) AS down, COALESCE(SUM(${UP}), 0) AS up
  FROM flows WHERE day = ? AND seq >= ? GROUP BY app, category, mac, ld`);
const addToGroup = db.prepare(`
  UPDATE flow_groups SET bytes = bytes + :bytes, down = down + :down, up = up + :up
  WHERE day = :day AND mac = :mac AND app IS :app AND category IS :category AND ldomain IS :ld`);
const insertGroup = db.prepare(`
  INSERT INTO flow_groups (day, app, category, mac, ldomain, bytes, first_seq, down, up)
  VALUES (:day, :app, :category, :mac, :ld, :bytes, :firstSeq, :down, :up)`);
function addToSummaries(day, fromSeq) {
  for (const r of newSites.all(day, fromSeq)) if (!addToSite.run({ ...r, day }).changes) insertSite.run({ ...r, day });
  for (const { firstSeq, ...r } of newGroups.all(day, fromSeq)) if (!addToGroup.run({ ...r, day }).changes) insertGroup.run({ ...r, firstSeq, day });
}
const upsertDay = db.prepare(
  `INSERT INTO flow_days (day, count, classifier, rev) VALUES (?, ?, ?, (SELECT MAX(COALESCE(MAX(rev), 0) + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) FROM flow_days))
   ON CONFLICT(day) DO UPDATE SET count = excluded.count, classifier = excluded.classifier, rev = excluded.rev`
);
const selectDay = db.prepare(
  `SELECT t, t_end, mac, app, category, domain, bytes, rx, tx, service, action, kind, confidence, source, ip, id, policy
   FROM flows WHERE day = ? ORDER BY seq`
);

const v = (x) => (x === undefined ? null : x);
// A row's values for insertFlow: down and up back in the record's own view.
const stored = (f) => {
  const r = turned(Number(f.t) || 0) ? { ...f, bytesRx: f.bytesTx, bytesTx: f.bytesRx } : f;
  return COLS.map((c) => v(r[c]));
};

// Back to the row shape the cache always used. Absent fields stay absent (not null), so a
// report serialises exactly as before.
function toRow(r) {
  const flip = turned(r.t);
  const row = {
    app: r.app,
    category: r.category,
    domain: r.domain,
    confidence: r.confidence,
    t: r.t,
    tEnd: r.t_end,
    bytes: r.bytes,
    bytesRx: flip ? r.rx : r.tx,
    bytesTx: flip ? r.tx : r.rx,
    service: r.service,
    action: r.action,
    mac: r.mac,
  };
  if (r.source != null) row.source = r.source;
  if (r.kind != null) row.kind = r.kind;
  if (r.ip != null) row.ip = r.ip;
  if (r.id != null) row.id = r.id;
  if (r.policy != null) row.policy = r.policy;
  for (const k of Object.keys(row)) if (row[k] === null) delete row[k];
  return row;
}

export function dayInfo() {
  return new Map(db.prepare(`SELECT day, count, classifier FROM flow_days`).all().map((r) => [r.day, r]));
}

export function readDay(day) {
  return selectDay.all(day).map(toRow);
}

// The same rows in chunks, for an export that must not hold a whole day at once.
export function* iterDay(day, chunk = 5000) {
  let rows = [];
  for (const r of selectDay.iterate(day)) {
    rows.push(toRow(r));
    if (rows.length >= chunk) {
      yield rows;
      rows = [];
    }
  }
  if (rows.length) yield rows;
}

export function writeDay(day, rows, classifier) {
  db.exec("BEGIN");
  try {
    deleteDayFlows.run(day);
    deleteDayGroups.run(day);
    let seq = 0;
    for (const f of rows || []) {
      insertFlow.run(day, seq++, ...stored(f));
    }
    buildGroups.run(day);
    rebuildSites(day);
    upsertDay.run(day, seq, classifier);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function deleteDay(day) {
  db.exec("BEGIN");
  try {
    deleteDayFlows.run(day);
    deleteDayGroups.run(day);
    deleteDayMeta.run(day);
    deleteDaySites.run(day);
    deleteDaySiteMark.run(day);
    // Days are deleted oldest first, as they pass the retention.
    if (!db.prepare(`SELECT 1 FROM flow_days WHERE day < ? LIMIT 1`).get(day)) deleteOldDests.run(day);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Told about long background work, for the activity log (UU-C-369): ("settle" | "summaries", done, total).
let report = () => {};
export const onWork = (fn) => {
  report = fn;
};

const inList = (days) => days.map(() => "?").join(",") || "NULL";

// Groups for these days, in first-seen order across them (days ascending, then seq).
export function groups(days, mac) {
  if (!days.length) return [];
  ensureSummaries(days);
  const sql = `SELECT day, app, category, mac, ldomain, bytes, ${S_DOWN} AS down, ${S_UP} AS up, first_seq AS firstSeq FROM flow_groups
    WHERE day IN (${inList(days)})${mac ? " AND mac = ?" : ""} ORDER BY day, first_seq`;
  return db.prepare(sql).all(...days, ...(mac ? [mac] : []));
}

// The same groups, computed from the flows themselves for a stretch inside the days (a
// clicked hour, UU-C-075): flow_groups only holds whole days.
export function groupsInRange(days, mac, from, to) {
  if (!days.length) return [];
  const sql = `SELECT day, app, category, mac, CASE WHEN app = 'Local network' THEN domain END AS ldomain,
      COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(${DOWN}), 0) AS down, COALESCE(SUM(${UP}), 0) AS up, MIN(seq) AS firstSeq
    FROM flows WHERE day IN (${inList(days)}) AND t >= ? AND t < ?${mac ? " AND mac = ?" : ""}
    GROUP BY day, app, category, mac, ldomain ORDER BY day, firstSeq`;
  return db.prepare(sql).all(...days, from, to, ...(mac ? [mac] : []));
}

// `span` ({ from, to }) limits rows to a stretch inside the days; omitted = whole days.
const spanSql = (span, args) => {
  if (!span) return "";
  args.push(span.from, span.to);
  return " AND t >= ? AND t < ?";
};

// Where one device's unnamed traffic went (UU-C-287): connections UniFi could not name, by the
// owner of the address (an IP-to-owner table, `source` "asn"), a name the same address had in
// another connection that day (`source` "ip"), or still bare (owner null). What the page
// shows next to "Unidentified", which UniFi's own counters cannot place.
export function unnamedOwners(days, mac, span) {
  if (!days.length || !mac) return [];
  const args = [...days, mac];
  const sql = `SELECT CASE WHEN source IN ('asn', 'ip') THEN app ELSE NULL END AS owner, COALESCE(SUM(bytes), 0) AS bytes, COUNT(*) AS n
    FROM flows WHERE day IN (${inList(days)}) AND mac = ? AND (source IN ('asn', 'ip') OR app = 'Unidentified') AND (action IS NULL OR action != 'blocked')${spanSql(span, args)}
    GROUP BY owner ORDER BY bytes DESC LIMIT 6`;
  return db.prepare(sql).all(...args);
}

// Rows of these days matching a filter, in the cache's own order (day, seq).
//   apps: exact app names; localDomains: "Local network" rows by destination.
export function rowsForApps(days, mac, apps, localDomains, span) {
  if (!days.length || (!apps.length && !localDomains.length)) return [];
  const conds = [];
  const args = [...days];
  const spanWhere = spanSql(span, args);
  if (mac) args.push(mac);
  if (apps.length) {
    conds.push(`app IN (${inList(apps)})`);
    args.push(...apps);
  }
  if (localDomains.length) {
    conds.push(`(app = 'Local network' AND domain IN (${inList(localDomains)}))`);
    args.push(...localDomains);
  }
  const sql = `SELECT t, t_end, mac, app, category, domain, bytes, rx, tx, service, action, kind, confidence, source, ip, id, policy
    FROM flows WHERE day IN (${inList(days)})${spanWhere}${mac ? " AND mac = ?" : ""} AND (${conds.join(" OR ")}) ORDER BY day, seq`;
  return db.prepare(sql).all(...args).map(toRow);
}

// The newest `limit` rows (t > 0), newest first; equal times keep the cache's order.
export function latest(days, mac, filter, limit, span) {
  if (!days.length) return [];
  const args = [...days];
  let where = `day IN (${inList(days)}) AND t > 0`;
  where += spanSql(span, args);
  // The days' own first and last moment (UU-C-346): without them a past day was searched for from
  // now backwards, through every connection since.
  ensureSummaries(days);
  const reach = db.prepare(`SELECT MIN(first) AS first, MAX(last) AS last FROM flow_sites WHERE day IN (?, ?)`).get(days[0], days[days.length - 1]);
  if (reach?.first != null && reach.last != null) {
    where += " AND t >= ? AND t <= ?";
    args.push(reach.first, reach.last);
  }
  if (mac) {
    where += " AND mac = ?";
    args.push(mac);
  }
  if (filter) {
    const conds = [];
    if (filter.apps.length) {
      conds.push(`app IN (${inList(filter.apps)})`);
      args.push(...filter.apps);
    }
    if (filter.localDomains.length) {
      conds.push(`(app = 'Local network' AND domain IN (${inList(filter.localDomains)}))`);
      args.push(...filter.localDomains);
    }
    if (!conds.length) return [];
    where += ` AND (${conds.join(" OR ")})`;
  }
  // Ordering every row of 30 days to keep 80 cost half a second (UU-C-208). Find the time of
  // the `limit`-th newest row by walking the time index, then take everything from that time
  // on and order it here: the same rows, ties included, in the same order.
  // One device or app: SQLite's own pick (its device or app index) is the narrow one.
  const via = mac || filter ? "" : " INDEXED BY flows_t";
  const cut = db.prepare(`SELECT t FROM flows${via} WHERE ${where} ORDER BY t DESC LIMIT 1 OFFSET ?`).get(...args, limit - 1);
  const sql = `SELECT t, t_end, mac, app, category, domain, bytes, rx, tx, service, action, kind, confidence, source, ip, id, policy, day, seq
    FROM flows${via} WHERE t >= ? AND ${where}`;
  const rows = db.prepare(sql).all(cut ? cut.t : 0, ...args);
  rows.sort((a, b) => b.t - a.t || (a.day < b.day ? -1 : a.day > b.day ? 1 : a.seq - b.seq));
  return rows.slice(0, limit).map(toRow);
}

// What each device talked to in many time windows (UU-C-208): items [{ mac, from, to }] → one
// list of { domain, bytes } per item, in order. The work is in destcore.js; destpool.js spreads
// it over the CPU cores when the list is long. It replaced one query per session (up to 2000 for
// a 30-day report, over half its time).
export function destinationsMany(days, items, limit = 3) {
  return destinationsParallel(db, FLOWS_FILE, days, items, limit);
}

// destinationsMany for a report's sessions, reading the connection records of a finished session
// only the first time (UU-C-343): a 90-day report spent 4.5 of its 6 s on them. `dayOf(ms)` is the
// local day key. A view worker is read-only, so it hands what it worked out to the main thread.
const SESSION_TOP = 15;
export function sessionDestinations(days, items, dayOf) {
  const out = new Array(items.length);
  const live = [];
  const save = [];
  // Read before the records: if a day is written in between, the saved result is stale, never wrong.
  const revs = db.prepare(`SELECT day, rev FROM flow_days ORDER BY day`).all();
  const asked = new Set(days);
  const today = dayOf(Date.now());
  const get = db.prepare(`SELECT stamp, top FROM session_dests WHERE mac = ? AND t0 = ? AND t1 = ?`);
  items.forEach((it, i) => {
    const win = savedWindow(revs, asked, dayOf(it.from), dayOf(it.to), today);
    if (win) {
      const hit = get.get(it.mac, it.from, it.to);
      if (hit?.stamp === win.stamp) {
        out[i] = JSON.parse(hit.top).map(([domain, bytes]) => ({ domain, bytes }));
        return;
      }
    }
    live.push({ i, win });
  });
  const found = destinationsMany(days, live.map(({ i }) => items[i]), SESSION_TOP);
  live.forEach(({ i, win }, k) => {
    out[i] = found[k];
    if (win) save.push([items[i].mac, items[i].from, items[i].to, win.day, win.stamp, JSON.stringify(found[k].map((d) => [d.domain, d.bytes]))]);
  });
  if (save.length) {
    if (VIEW_WORKER) parentPort.postMessage({ sessionDests: save });
    else saveSessionDests(save);
  }
  return out;
}

export function saveSessionDests(rows) {
  const put = db.prepare(`INSERT OR REPLACE INTO session_dests (mac, t0, t1, day, stamp, top) VALUES (?, ?, ?, ?, ?, ?)`);
  db.exec("BEGIN");
  try {
    for (const r of rows) put.run(...r);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    // The report has its answer; the next one works these out again.
    logError("saving session destinations", err);
  }
}

// Every destination of these days, one row per (domain, app, category, device) with its
// connections, bytes, first and last time — the Sites page (UU-C-135). `ip` is one address
// seen for it (rows named from another flow keep the address in `ip`).
export function siteSummary(days, mac, span) {
  if (!days.length) return [];
  if (!span) return siteSummaryDays(days, mac);
  const args = [...days];
  let where = `day IN (${inList(days)})`;
  where += spanSql(span, args);
  if (mac) {
    where += " AND mac = ?";
    args.push(mac);
  }
  const sql = `SELECT domain, app, category, MAX(ip) AS ip, mac, COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes,
      COALESCE(SUM(${DOWN}), 0) AS down, COALESCE(SUM(${UP}), 0) AS up,
      MIN(CASE WHEN t > 0 THEN t END) AS first, MAX(t) AS last
    FROM flows WHERE ${where} GROUP BY domain, app, category, mac`;
  return db.prepare(sql).all(...args);
}

// Whole days come from flow_sites and flow_groups; days written before they had what is asked of
// them are built on first use.
function ensureSummaries(days) {
  const built = siteDaysBuilt();
  let missing = days.filter((d) => !built.has(d));
  if (!missing.length) return;
  if (VIEW_WORKER) {
    // A day with no connection records has nothing to summarise. One that has them but no
    // summary yet cannot be built read-only: the main thread answers this request (UU-C-210).
    const info = dayInfo();
    missing = missing.filter((d) => info.get(d)?.count > 0);
    if (!missing.length) return;
    throw new Error("flow summaries not built yet");
  }
  db.exec("BEGIN");
  try {
    for (const d of missing) {
      deleteDayGroups.run(d);
      buildGroups.run(d);
      rebuildSites(d);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// One day every moment after an upgrade, so that no page waits for all of them at once.
let backfilled = 0;
function backfillSummaries() {
  const built = siteDaysBuilt();
  const left = [...dayInfo().keys()].filter((d) => !built.has(d));
  if (!left.length) {
    if (backfilled > 1) report("summaries", backfilled, backfilled);
    backfilled = 0;
    return;
  }
  // A single day is everyday business and not worth an entry.
  if (backfilled + left.length > 1) report("summaries", backfilled, backfilled + left.length);
  ensureSummaries([left[0]]);
  backfilled += 1;
  setTimeout(backfillSummaries, 250).unref?.();
}
// Always on the main thread, not only after an upgrade (UU-C-210): view workers are read-only,
// and a day without its summaries sends their request back to the main thread.
if (!VIEW_WORKER) setTimeout(backfillSummaries, splitAdded ? 5000 : 1000).unref?.();

function siteSummaryDays(days, mac) {
  ensureSummaries(days);
  // The exchange is only written into the query when some day needs it.
  const some = db.prepare(`SELECT 1 FROM flow_site_days WHERE swap = 1 LIMIT 1`).get();
  const cols = `domain, app, category, mac, MAX(ip) AS ip, SUM(n) AS n, SUM(bytes) AS bytes, SUM(${some ? S_DOWN : "down"}) AS down, SUM(${some ? S_UP : "up"}) AS up, MIN(first) AS first, MAX(last) AS last`;
  // `days` are all the stored days between the first and the last.
  if (!mac && days.length > 5) return db.prepare(`SELECT ${cols} FROM flow_sites INDEXED BY flow_sites_site WHERE day >= ? AND day <= ? GROUP BY domain, app, category, mac`).all(days[0], days[days.length - 1]);
  return db.prepare(`SELECT ${cols} FROM flow_sites INDEXED BY flow_sites_day WHERE day IN (${inList(days)})${mac ? " AND mac = ?" : ""} GROUP BY domain, app, category, mac`).all(...days, ...(mac ? [mac] : []));
}

// Devices with connections in these days, for the Sites device picker.
export function siteDevices(days, span) {
  if (!days.length) return [];
  if (!span) {
    ensureSummaries(days);
    return db.prepare(`SELECT mac, SUM(n) AS n FROM flow_sites WHERE day IN (${inList(days)}) GROUP BY mac ORDER BY n DESC`).all(...days);
  }
  const args = [...days];
  const where = `day IN (${inList(days)})${spanSql(span, args)}`;
  return db.prepare(`SELECT mac, COUNT(*) AS n FROM flows WHERE ${where} GROUP BY mac ORDER BY n DESC`).all(...args);
}

// The newest connections to these raw destinations, newest first.
export function siteHits(days, mac, domains, limit = 50, span) {
  if (!days.length || !domains.length) return [];
  const args = [...days];
  let where = `day IN (${inList(days)}) AND t > 0`;
  where += spanSql(span, args);
  if (mac) {
    where += " AND mac = ?";
    args.push(mac);
  }
  where += ` AND domain IN (${inList(domains)})`;
  args.push(...domains);
  return db
    .prepare(`SELECT t, t_end, mac, app, category, domain, bytes, rx, tx, service, action, kind, confidence, source, ip, id, policy FROM flows WHERE ${where} ORDER BY t DESC, day, seq LIMIT ?`)
    .all(...args, limit)
    .map(toRow);
}

// Addresses of these days that UniFi gave no name, the most data first (UU-C-367).
export function unnamedAddresses(days, limit = 400) {
  if (!days.length) return [];
  ensureSummaries(days);
  return db.prepare(`SELECT domain FROM flow_sites WHERE day IN (${inList(days)}) AND domain GLOB '[0-9]*.[0-9]*.[0-9]*.[0-9]*' AND domain NOT GLOB '*[^0-9.]*' GROUP BY domain ORDER BY SUM(bytes) DESC LIMIT ?`).all(...days, limit).map((r) => r.domain);
}

// ---- direction (UU-C-365) ----
// A day's internet traffic per device, as the records say it.
export function daySplit(day) {
  ensureSummaries([day]);
  return db.prepare(`SELECT mac, SUM(${S_DOWN}) AS down, SUM(${S_UP}) AS up FROM flow_groups WHERE day = ? AND app IS NOT 'Local network' GROUP BY mac`).all(day);
}
// What each device did with each destination over whole days (for direction.habits).
export function pairSplit(days) {
  ensureSummaries(days);
  return db.prepare(`SELECT mac || '|' || domain AS key, SUM(${S_DOWN}) AS down, SUM(${S_UP}) AS up FROM flow_sites WHERE day IN (${inList(days)}) AND app IS NOT 'Local network' GROUP BY mac, domain`).all(...days);
}
// The connections themselves (for direction.turningPoint).
export function pairRows(days) {
  return db.prepare(`SELECT t, mac || '|' || domain AS key, ${DOWN} AS down, ${UP} AS up FROM flows WHERE day IN (${inList(days)}) AND t > 0 AND bytes > 50000 AND app IS NOT 'Local network'`).all(...days);
}
// Records count the other way from `at` on. Whole days after it are read exchanged; a day it falls
// in, and the open day, are summed up again.
export function addFlip(at, openDay) {
  if (db.prepare(`SELECT 1 FROM flow_flips WHERE at = ?`).get(at)) return false;
  const spans = db.prepare(`SELECT day, MIN(first) AS first, MAX(last) AS last FROM flow_sites GROUP BY day`).all();
  db.exec("BEGIN");
  try {
    db.prepare(`INSERT OR IGNORE INTO flow_flips (at) VALUES (?)`).run(at);
    const swap = db.prepare(`UPDATE flow_site_days SET swap = 1 - swap WHERE day = ?`);
    for (const d of spans) {
      if (d.last == null || d.last < at) continue;
      if (d.first >= at && d.day !== openDay) swap.run(d.day);
      else deleteDaySiteMark.run(d.day);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  flips.at = 0;
  ensureSummaries(spans.map((d) => d.day));
  if (!settling) {
    settling = true;
    setTimeout(settleAll, 5000).unref?.();
  }
  return true;
}

// Days read exchanged are put right in place, one every two seconds, so long periods are as quick
// as before the flip was found.
export function settleSwapped() {
  const day = db.prepare(`SELECT day FROM flow_site_days WHERE swap = 1 ORDER BY day DESC LIMIT 1`).get()?.day;
  if (!day) return false;
  db.exec("BEGIN");
  try {
    for (const table of ["flow_sites", "flow_groups"]) db.prepare(`UPDATE ${table} SET down = up, up = down WHERE day = ?`).run(day);
    db.prepare(`UPDATE flow_site_days SET swap = 0 WHERE day = ?`).run(day);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return true;
}
let settled = 0;
let settling = false;
function settleAll() {
  try {
    const left = db.prepare(`SELECT COUNT(*) AS n FROM flow_site_days WHERE swap = 1`).get().n;
    if (!left) {
      if (settled) report("settle", settled, settled);
      settled = 0;
      settling = false;
      return;
    }
    settling = true;
    report("settle", settled, settled + left);
    settleSwapped();
    settled += 1;
    setTimeout(settleAll, 2000).unref?.();
  } catch (err) {
    settling = false;
    logError("settling turned days", err);
  }
}
if (!VIEW_WORKER) setTimeout(() => settling || settleAll(), 30000).unref?.();

// Shutdown (UU-C-142): fold the WAL into the database file and close it.
export function close() {
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    /* closing anyway */
  }
  db.close();
}

// Blocked rows still without a rule (UU-C-152), and naming one by its primary key.
export function blockedWithoutRule(days, since) {
  if (!days.length) return [];
  return db
    .prepare(`SELECT day, seq, id, t, mac FROM flows INDEXED BY flows_blocked WHERE action = 'blocked' AND day IN (${inList(days)}) AND t >= ? AND policy IS NULL`)
    .all(...days, since);
}

const setPolicyStmt = db.prepare(`UPDATE flows SET policy = ? WHERE day = ? AND seq = ?`);
export function setPolicies(rows) {
  db.exec("BEGIN");
  try {
    for (const r of rows) setPolicyStmt.run(r.policy, r.day, r.seq);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// One device's blocked connections in [from, to), newest first (UU-C-153), for the detail panel.
export function blockedRows(days, from, to, mac, limit = 500) {
  if (!days.length) return [];
  return db
    .prepare(
      `SELECT t, t_end, domain, ip, service, policy, bytes FROM flows INDEXED BY flows_blocked
       WHERE action = 'blocked' AND day IN (${inList(days)}) AND t >= ? AND t < ? AND mac = ? ORDER BY t DESC LIMIT ?`
    )
    .all(...days, from, to, mac, limit);
}

// Every blocked connection in [from, to), per device in time order (UU-C-156), for incidents:
// [t, mac, domain, ip, service, policy].
export function blockedAll(days, from, to) {
  if (!days.length) return [];
  const stmt = db.prepare(
    `SELECT t, mac, domain, ip, service, policy FROM flows INDEXED BY flows_blocked
     WHERE action = 'blocked' AND day IN (${inList(days)}) AND t >= ? AND t < ? ORDER BY mac, t`
  );
  stmt.setReturnArrays(true);
  return stmt.all(...days, from, to);
}

// Appending to an open day (UU-C-166). Rewriting the whole day on every update — read ~150k
// rows into memory, merge, delete, insert them all again — froze the server for ~5 s each
// time on a busy network. New rows get the next seq numbers and are added to the day's summaries.
export function flowKeysSince(day, since) {
  const rows = db.prepare(`SELECT id, t, mac, domain, bytes FROM flows WHERE day = ? AND t >= ?`).all(day, since);
  return new Set(rows.map((r) => r.id || `${r.t}|${r.mac}|${r.domain}|${r.bytes}`));
}

// Destinations UniFi resolved earlier today ("<ip>_<name>"), so a new bare-IP flow can borrow
// the name like it does in a whole-day pass.
export function namedAddresses(day) {
  return db
    .prepare(`SELECT DISTINCT domain FROM flows WHERE day = ? AND domain GLOB '[0-9]*.[0-9]*.[0-9]*.[0-9]*[._]*'`)
    .all(day)
    .map((r) => r.domain);
}

const swappedDay = db.prepare(`SELECT 1 FROM flow_site_days WHERE day = ? AND swap = 1`);
export function appendDay(day, rows, classifier) {
  db.exec("BEGIN");
  try {
    const from = db.prepare(`SELECT COALESCE(MAX(seq), -1) + 1 AS s FROM flows WHERE day = ?`).get(day).s;
    let seq = from;
    for (const f of rows) insertFlow.run(day, seq++, ...stored(f));
    if (from > 0 && siteDaysBuilt().has(day) && !swappedDay.get(day)) addToSummaries(day, from);
    else {
      deleteDayGroups.run(day);
      buildGroups.run(day);
      rebuildSites(day);
    }
    upsertDay.run(day, seq, classifier);
    db.exec("COMMIT");
    return seq;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
