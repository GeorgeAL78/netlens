import { setZone } from "./stamp.js";
import { exec } from "node:child_process";
import zlib from "node:zlib";
import readline from "node:readline";
import { pipeline } from "node:stream/promises";
import * as auth from "./auth.js";
import express from "express";
import cors from "cors";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appRoot, databaseDir } from "./paths.js";
import * as db from "./db.js";
import * as unifi from "./unifi.js";
import * as cache from "./cache.js";
import * as flowstore from "./flowstore.js";
import * as views from "./views.js";
import { within } from "./updates.js";
import * as probe from "./probe.js";
import * as presence from "./presence.js";
import * as watchlist from "./watchlist.js";
import * as addresses from "./addresses.js";
import * as activity from "./activity.js";
import { describe } from "./networks.js";
import * as wifijoins from "./wifijoins.js";
import * as blockedrules from "./blockedrules.js";
import * as firewall from "./firewall.js";
import * as expected from "./expected.js";
import { comings, usualHours } from "./comings.js";
import * as guests from "./guests.js";
import * as fingerprint from "./fingerprint.js";
import * as wifiproblems from "./wifiproblems.js";
import { siteCategory } from "./sitecats.js";
import { BUCKET_MS } from "./buckets.js";
import { checkDay, isOff } from "./selfcheck.js";
import { internetCheck } from "./gateway.js";
import * as siem from "./siem.js";
import * as health from "./health.js";
import * as cablelinks from "./cablelinks.js";
import * as insights from "./insights.js";
import * as airview from "./airview.js";
import * as live from "./live.js";
import {
  namesMatchApp,
  appMatchesFlow,
  sessionize,
  isInfrastructureDomain,
  domainFoldsIntoApp,
  registrableDomain,
  asnOwnerForIp,
  localHostName,
} from "./classify.js";
import { logError } from "./log.js";
import { makerOf } from "./oui.js";
import { parentPort, workerData } from "node:worker_threads";
import { VIEW_WORKER } from "./role.js";
import * as viewpool from "./viewpool.js";
import * as apispec from "./apispec.js";
import { mcpPost } from "./mcp.js";
import { cards } from "./overview.js";
import { createRemember } from "./remember.js";
import { newChangeNotes, recentChanges } from "./changes.js";
import * as netconfig from "./netconfig.js";
import * as vpn from "./vpn.js";
import * as notify from "./notify.js";
import * as speedtest from "./speedtest.js";
import { checkup, sameAddress } from "./checkup.js";
import { addresses as addressList, byPlace, inSubnet } from "./netsummary.js";
import { reachTable } from "./reach.js";
import * as statlist from "./statlist.js";
import * as roomtest from "./roomtest.js";
import { weekly } from "./report.js";
import { outages as lineOutages } from "./line.js";

const app = express();

// View mode (UU-C-210, viewpool.js): this thread only answers the main thread's read-only page
// requests. Nothing else may reach it, and before answering it catches up with any data the
// main thread has written since its last request.
let viewVersion = -1;
if (VIEW_WORKER) {
  app.use((req, res, next) => {
    if (!viewpool.trusted(req, workerData.secret)) return res.status(403).end();
    const v = Number(req.get("x-netlens-data"));
    if (Number.isFinite(v) && v !== viewVersion) {
      // Only files that changed on disk are read again, so this is cheap.
      cache.reloadChanged();
      tz = db.getSetting("tz", "") || systemTz();
      viewVersion = v;
    }
    next();
  });
}

// ---- Server mode (Docker, UU-C-054, UU-C-059) --------------------------------------------
// The app runs as a container with a web UI. Connection settings and the login password are
// managed in the UI (first-run setup, then Settings) and stored in the app's database.
// Environment variables only seed empty settings on first start, for scripted installs.
const SERVER_MODE = process.env.UNIFI_SERVER_MODE === "1";
const BIND = process.env.UNIFI_BIND || (SERVER_MODE ? "0.0.0.0" : "127.0.0.1");

// One-time start-up settings: the main thread only, never a view worker (UU-C-210).
if (!VIEW_WORKER) {
  // Wired speeds stored before UU-C-291 are corrected from the switch's port table, once.
  try {
    const fixed = db.fixWiredRatesFromPorts();
    if (fixed) console.log(`wired speeds corrected from the switch ports: ${fixed} reading(s)`);
  } catch (err) {
    console.warn(`wired speed correction skipped: ${err.message}`);
  }
  if (process.env.SIEM_PORT && !db.getSetting("siem_port", "")) db.applyConnectionSettings({ siemPort: process.env.SIEM_PORT });
  // The container listens for UniFi's syslog (ad-block counts) on 5514 by default (UU-C-079), so
  // only UniFi's SIEM server needs pointing at it. Applied once: a port cleared in Settings stays off.
  if (SERVER_MODE && !db.metaGet("siem_default_applied")) {
    if (!db.getSetting("siem_port", "")) db.applyConnectionSettings({ siemPort: 5514 });
    db.metaSet("siem_default_applied", "1");
  }
  // Forgotten password: start once with NETLENS_RESET_PASSWORD=1, then set a new one in the UI.
  if (process.env.NETLENS_RESET_PASSWORD === "1" && auth.hasPassword()) {
    auth.clearPassword();
    console.warn("NETLENS_RESET_PASSWORD=1: the login password was cleared — set a new one in the UI, then remove the variable");
  }
  // Older installs set UI_PASSWORD in the environment; adopt it once, then the UI owns it.
  if (process.env.UI_PASSWORD && !auth.hasPassword()) auth.setPassword(process.env.UI_PASSWORD);
}

// Container health check; deliberately before the login.
app.get("/healthz", (_req, res) => res.json({ ok: true, version: process.env.APP_VERSION || "dev" }));

// Login (UU-C-059). Until a password exists the app is open, so the first-run setup can set
// one; after that every page and API call needs the session cookie. Plain HTTP on the LAN —
// fine for a home network, not for the internet.
const OPEN_PATHS = new Set(["/healthz", "/login", "/api/login", "/api/logout"]);
// The access key (UU-C-204): GET under /api/ only, never the history export (every record in one
// file). A full key (UU-C-227) also makes the safe changes in server/apispec.js, and either key
// may use the MCP endpoint, which offers the write tools only to a full key. Wrong keys count
// towards the same lockout as wrong passwords.
const KEY_DENIED = new Set(["/api/history/export"]);
app.use((req, res, next) => {
  // A view worker's requests were checked by the main thread and by the gate above.
  if (VIEW_WORKER) return next();
  const key = auth.bearer(req);
  if (key && auth.hasPassword()) {
    const ip = req.ip || req.socket.remoteAddress || "?";
    if (auth.lockedOut(ip)) return res.status(429).json({ error: "Too many attempts — try again in 5 minutes" });
    if (!auth.checkToken(key)) {
      auth.recordFailure(ip);
      return res.status(401).json({ error: "access key not valid" });
    }
    req.keyScope = auth.tokenScope();
    if (req.path === "/mcp") return next();
    if (req.method === "GET" && req.path.startsWith("/api/") && !KEY_DENIED.has(req.path)) return next();
    if (req.keyScope === "full" && apispec.isKeyWrite(req.method, req.path)) return next();
    return res.status(403).json({ error: req.keyScope === "full" ? "the access key cannot do this: only reading and the changes in /api/openapi.json" : "the access key can only read data" });
  }
  if (!auth.hasPassword() || OPEN_PATHS.has(req.path) || auth.hasSession(req)) return next();
  if (req.path === "/mcp") return res.status(401).set("WWW-Authenticate", 'Bearer realm="netlens"').json({ error: "an access key is required: Settings › API and AI access" });
  if (req.path.startsWith("/api/")) return res.status(401).json({ error: "login required" });
  return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
});
app.get("/login", (_req, res) => {
  res.type("html").send(auth.LOGIN_PAGE);
});
if (!VIEW_WORKER && SERVER_MODE && !auth.hasPassword() && db.getSetting("login_disabled", "") !== "1") {
  console.warn("No login password yet: open the web UI and finish the setup to set one");
}
// UNIFI_PORT wins over the stored setting so a second instance can run alongside the
// production instance for testing without editing its saved configuration.
const port = Number(process.env.UNIFI_PORT || db.getSetting("port", process.env.PORT || 3780));
// TZ from the container (Unraid passes the server's own); otherwise the system timezone.
// `let`: the timezone can be changed in Settings without a restart (UU-C-059).
const systemTz = () => process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let tz = db.getSetting("tz", "") || systemTz();
setZone(tz);
// Settings › Updates; changing it reschedules the timer at once (UU-C-144).
let snapshotMinutes = db.clampMinutes(db.getSetting("snapshot_minutes", process.env.SNAPSHOT_MINUTES || 5));

// origin:true reflected ANY origin, so any page the owner visited could read
// /api/settings (API key and all) and drive PUT /api/settings and POST /api/shutdown.
// The UI is same-origin in both Electron and production; vite dev runs on another
// localhost port, so allow loopback only.
const LOOPBACK_ORIGIN = /^https?:\/\/(127\.0\.0\.1|\[::1\]|localhost)(:\d+)?$/i;
app.use(
  cors({
    origin(origin, cb) {
      // No Origin header at all = same-origin or a non-browser client.
      if (!origin || LOOPBACK_ORIGIN.test(origin)) return cb(null, true);
      return cb(null, false);
    },
  })
);
// The two streams of a room test (UU-C-395): before anything that reads or remembers requests, and
// never with an access key.
const noKey = (req, res, next) => (req.keyScope ? res.status(403).json({ error: "not with an access key" }) : next());
app.get("/api/roomtest/down", noKey, roomtest.down);
app.post("/api/roomtest/up", noKey, roomtest.up);
app.use(express.json());

// Answers remembered until the data changes, and pages kept ready (server/remember.js).
const { dataChanged, middleware: rememberAnswers, ask } = createRemember({
  todayKey: () => zonedDateKey(Date.now()),
  buildOverview: (date) => findingsBody({ date }),
});
app.use(rememberAnswers);

function sendError(res, source, err) {
  logError(source, err);
  res.status(500).json({ error: err.message });
}

const UNIDENTIFIED_APP = 65535;
const UNIDENTIFIED_CAT = 255;

// `new Date("YYYY-MM-DDT00:00:00")` parses in the OS zone, not `tz`. With the two in
// agreement that happens to be right; under TZ=UTC, midnight for "2026-09-18" resolved to
// 2026-09-17T00:00Z — the wrong calendar day. Resolve the real offset instead.
// One formatter per timezone and shape (UU-C-208). Building an Intl.DateTimeFormat costs far
// more than formatting with it, and a 30-day report formats hundreds of thousands of times:
// 1.9 s of an 8 s report went to building formatters. `tz` can change in Settings, so it is
// part of the key.
const formatters = new Map();
function fmtOf(locale, options) {
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = formatters.get(key);
  if (!f) {
    if (formatters.size > 64) formatters.clear();
    f = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, f);
  }
  return f;
}

function tzOffsetMs(at) {
  const p = Object.fromEntries(
    fmtOf("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value])
  );
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUTC - at;
}

// Midnight in `tz` for a YYYY-MM-DD key, as a UTC instant. Resolved twice so a date
// whose offset changes that day (DST) still lands on the true local midnight.
function zonedMidnight(dateStr) {
  const naive = Date.parse(`${dateStr}T00:00:00Z`);
  const first = naive - tzOffsetMs(naive);
  const second = naive - tzOffsetMs(first);
  return second;
}

// Calendar arithmetic, not `± 86400000`. On 2026-11-02 (the day after DST ends) the
// old subtraction put yesterday's start at 01:00 instead of midnight.
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function zonedDateKey(ms) {
  return fmtOf("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

function zonedHour(ms) {
  return Number(
    fmtOf("en-US", {
      timeZone: tz,
      hour: "numeric",
      hourCycle: "h23",
    }).format(new Date(ms))
  );
}

function rangeFor(query) {
  const now = Date.now();
  const period = query.period || "today";
  const todayKey = zonedDateKey(now);
  // A stretch inside one day — a clicked hour (UU-C-075) — drawn in 5-minute bars.
  const from = Number(query.from);
  const to = Number(query.to);
  if (Number.isFinite(from) && Number.isFinite(to) && to > from && to - from <= 86400000) {
    return { start: from, end: Math.max(from, Math.min(to, now)), grain: "5min", label: `${from}-${to}`, partial: true };
  }
  if (period === "custom" && query.date) {
    return {
      start: zonedMidnight(query.date),
      end: zonedMidnight(addDays(query.date, 1)),
      grain: "hour",
      label: query.date,
    };
  }
  if (period === "yesterday") {
    const key = addDays(todayKey, -1);
    return { start: zonedMidnight(key), end: zonedMidnight(todayKey), grain: "hour", label: key };
  }
  // Multi-day views, one bar per day. Full detail exists for the cache's 30 days; 90 days
  // reaches back through UniFi's daily per-device totals (UU-C-053, UU-C-057).
  const multi = /^(7|14|30|90)d$/.exec(period);
  if (multi) {
    const n = Number(multi[1]);
    return { start: zonedMidnight(addDays(todayKey, -(n - 1))), end: now, grain: "day", label: `last-${n}-days` };
  }
  return { start: zonedMidnight(todayKey), end: now, grain: "hour", label: todayKey };
}

// The cache stores whole local days. Every period is just a list of day keys:
// today is one, yesterday is one, 7d is seven, custom is the picked one.
function dayKeysForRange(start, end) {
  if (!(end > start)) return [];
  const keys = [];
  // Walk the calendar, so a 23- or 25-hour DST day is still exactly one key.
  let key = zonedDateKey(start);
  const lastKey = zonedDateKey(end - 1);
  for (let guard = 0; guard < 400; guard += 1) {
    keys.push(key);
    if (key === lastKey) break;
    key = addDays(key, 1);
  }
  return keys;
}

// Time UniFi had already deleted before this app saved it (UU-F-053). Worked out from
// what is cached, at report time, so existing day files need no migration:
//   * a finished day with no traffic at all: UniFi returned nothing when it was fetched
//     (Sep 24-27, after a 15-day gap);
//   * hours with time detail but zero bytes for the WHOLE network: this network is never
//     silent (the quietest hour of any complete day carried 47 MB), so an empty hour means
//     the data was gone when it was read (Sep 28 00:00-19:00);
//   * a finished day recorded only up to `coveredThrough`, outside the fetch window, so no
//     later fetch will complete it (Sep 23 after 09:22).
// Lost time is a property of the moment, not of the selection, so it is computed from the
// unfiltered buckets and is the same for every device and app.
const HOUR = 60 * 60 * 1000;

function lostSpansFor(bundle, start, end) {
  const now = Date.now();
  const oldestFetchable = addDays(zonedDateKey(now), -(FETCH_DAYS - 1));
  const covered = (a, b) =>
    bundle.bucketSpans.reduce((n, [x, y]) => n + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
  const perHour = new Map();
  const lumps = new Map(); // a stretch known only as one total (UU-C-328): its start -> [end, bytes]
  for (const r of bundle.buckets) {
    const h = Math.floor(r[0] / HOUR) * HOUR;
    if (r[7] > HOUR) {
      const cur = lumps.get(r[0]) || [r[0] + r[7], 0];
      cur[1] += r[4] + r[5];
      lumps.set(r[0], cur);
      continue;
    }
    perHour.set(h, (perHour.get(h) || 0) + r[4] + r[5]);
  }
  const raw = [];
  // Days with no cache file at all, from before the app ran or lost in a gap, and too old
  // to be fetched now: nothing was ever saved. Days inside the fetch window are not marked —
  // the next fetch fills them.
  const present = new Set(bundle.perDay.map((d) => d.dayKey));
  for (const dayKey of dayKeysForRange(start, Math.min(end, now))) {
    if (!present.has(dayKey) && dayKey < oldestFetchable) {
      raw.push({ from: dayStartOf(dayKey), to: dayEndOf(dayKey), dayKey, whole: true });
    }
  }
  for (const day of bundle.perDay) {
    const closed = day.end <= now;
    const dayBytes = (day.traffic || []).reduce(
      (n, c) => n + c.usage.reduce((m, u) => m + (u.totalBytes || u.bytesRx + u.bytesTx), 0),
      0
    );
    if (closed && day.fetchedAt && !dayBytes) {
      raw.push({ from: day.start, to: day.end, dayKey: day.dayKey, whole: true });
      continue;
    }
    for (let h = day.start; h + HOUR <= Math.min(day.end, now); h += HOUR) {
      const lump = lumps.get(h);
      if (lump) {
        raw.push({ from: h, to: lump[0], dayKey: day.dayKey, lumpBytes: lump[1] });
        h = lump[0] - HOUR;
        continue;
      }
      if (covered(h, h + HOUR) >= HOUR && !(perHour.get(h) > 0)) raw.push({ from: h, to: h + HOUR, dayKey: day.dayKey });
    }
    if (closed && day.coveredThrough && day.coveredThrough < day.end - 5 * 60 * 1000 && day.dayKey < oldestFetchable) {
      raw.push({ from: day.coveredThrough, to: day.end, dayKey: day.dayKey });
    }
  }
  // Merge touching spans within a day.
  const out = [];
  for (const sp of raw.sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && last.dayKey === sp.dayKey && sp.from <= last.to && last.lumpBytes == null && sp.lumpBytes == null) {
      last.to = Math.max(last.to, sp.to);
      last.whole = last.whole || sp.whole || (last.from <= dayStartOf(sp.dayKey) && last.to >= dayEndOf(sp.dayKey));
    } else out.push({ ...sp });
  }
  return out
    .map((sp) => ({ ...sp, from: Math.max(sp.from, start), to: Math.min(sp.to, end) }))
    .filter((sp) => sp.to > sp.from)
    .map((sp) => ({
      ...sp,
      at: formatClock(sp.from, tz),
      endAt: formatClock(sp.to, tz),
      whole: Boolean(sp.whole) || (sp.from <= dayStartOf(sp.dayKey) && sp.to >= dayEndOf(sp.dayKey)),
    }));
}

function dayStartOf(dayKey) {
  return zonedMidnight(dayKey);
}

function dayEndOf(dayKey) {
  return zonedMidnight(addDays(dayKey, 1));
}

function dayJob(dayKey) {
  // End is the next local midnight, which is 23 h or 25 h away across a DST change.
  return { dayKey, start: zonedMidnight(dayKey), end: zonedMidnight(addDays(dayKey, 1)) };
}

// How far back we ever ask UniFi. Independent of how long days are kept on disk
// (cache.RETAIN_DAYS = 90): old days stay readable, they just stop being refreshed.
const FETCH_DAYS = 8;

// Days that fall between the oldest day we already hold and the automatic fetch
// window, with nothing cached. This is the "laptop was shut for two weeks" case: the
// normal warm only reaches back FETCH_DAYS, so the days in between stay blank unless
// the owner asks for them. Empty on a fresh install — there is no gap to fill yet.
function gapDays() {
  const todayKey = zonedDateKey(Date.now());
  const cached = cache.cachedDayKeys();
  if (!cached.length) return [];
  const retainFloor = addDays(todayKey, -(cache.RETAIN_DAYS - 1));
  const fetchFloor = addDays(todayKey, -(FETCH_DAYS - 1));
  let key = cached[0] > retainFloor ? cached[0] : retainFloor;
  const out = [];
  for (let guard = 0; guard < cache.RETAIN_DAYS + 2 && key < fetchFloor; guard += 1) {
    if (!cache.hasDay(key)) out.push(key);
    key = addDays(key, 1);
  }
  return out;
}

// Warming this span covers today, yesterday and the 7d view — they are days inside it.
function defaultCacheJobs() {
  const todayKey = zonedDateKey(Date.now());
  const keys = [];
  for (let i = FETCH_DAYS - 1; i >= 0; i -= 1) keys.push(addDays(todayKey, -i));
  return keys.map(dayJob);
}

function canonicalAppId(appId, catId, maps) {
  const id = Number(appId);
  if (!Number.isFinite(id)) return appId;
  if (id === UNIDENTIFIED_APP) return id;
  const compound = (Number(catId) << 16) + (id & 0xffff);
  if (id > 0xffff) {
    if (maps?.apps?.[id]) return id;
    if (maps?.apps?.[compound]) return compound;
    return id;
  }
  if (maps?.apps?.[compound]) return compound;
  return compound;
}

function appName(id, catId, maps) {
  if (Number(id) === UNIDENTIFIED_APP) return "Unidentified";
  if (maps.apps[id]) return maps.apps[id];
  const compound = (Number(catId) << 16) + (Number(id) & 0xffff);
  return maps.apps[compound] || `App ${id}`;
}

function catName(id, maps) {
  if (id === UNIDENTIFIED_CAT) return "Unknown";
  return maps.cats[id] || `Category ${id}`;
}

function flattenTraffic(traffic, macFilter, maps) {
  const rows = [];
  for (const item of traffic) {
    const mac = item.client.mac;
    if (macFilter && mac !== macFilter) continue;
    for (const u of item.usage) {
      rows.push({
        mac,
        name: item.client.name,
        appId: canonicalAppId(u.appId, u.catId, maps),
        catId: u.catId,
        bytesRx: u.bytesRx,
        bytesTx: u.bytesTx,
        totalBytes: u.totalBytes || u.bytesRx + u.bytesTx,
        activitySeconds: u.activitySeconds,
      });
    }
  }
  return rows;
}

// The DPI rows of a stretch inside a day, from its 5-minute (and hourly) buckets, shaped like
// flattenTraffic's. Day totals cannot be cut to an hour, so a stretch is counted from what the
// chart draws (UU-C-075).
function bucketTrafficRows(buckets, start, end, macFilter, maps, traffic) {
  const names = new Map((traffic || []).map((i) => [i.client.mac, i.client.name]));
  const rows = [];
  for (const b of buckets) {
    if (b[0] < start || b[0] >= end) continue;
    if (macFilter && b[1] !== macFilter) continue;
    if (b[7] > HOUR && b[0] + b[7] > end) continue; // a lump reaching past the stretch
    rows.push({
      mac: b[1],
      name: names.get(b[1]),
      appId: canonicalAppId(b[2], b[3], maps),
      catId: b[3],
      bytesRx: b[4],
      bytesTx: b[5],
      totalBytes: b[4] + b[5],
      activitySeconds: b[6],
    });
  }
  return rows;
}

function zonedClock(ms) {
  return fmtOf("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
}

function filterCategory(rows, category) {
  if (!category || category === "all") return rows;
  const wanted = Number(category);
  if (Number.isNaN(wanted)) return rows;
  return rows.filter((r) => r.catId === wanted);
}

function filterApp(rows, appId, maps) {
  if (appId == null || appId === "" || appId === "all") return rows;
  const wanted = canonicalAppId(Number(appId), 0, maps);
  if (Number.isNaN(Number(wanted))) return rows;
  const wantedName = String(maps?.apps?.[wanted] || dpiAppName(wanted, maps) || "").toLowerCase();
  return rows.filter((r) => {
    const id = canonicalAppId(r.appId, r.catId, maps);
    if (id === wanted || r.appId === wanted) return true;
    if (!wantedName) return false;
    return String(appName(id, r.catId, maps)).toLowerCase() === wantedName;
  });
}

function dpiAppName(appId, maps) {
  const id = Number(appId);
  if (!Number.isFinite(id)) return "";
  return maps.apps[id] || "";
}

function flowMatchesSelectedApp(classified, appId, maps, svcName) {
  // A service we classified ourselves has no DPI id, so it is selected by name.
  if (svcName) return String(classified.app) === svcName;
  if (appId == null || appId === "" || appId === "all") return true;
  return appMatchesFlow(classified.app, dpiAppName(appId, maps));
}

function formatClock(ms, timeZone) {
  return fmtOf("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h12",
  }).format(new Date(ms));
}

// Newest-first slice(0, 200) hid every day but today on a 7-day map: 565 of 2,339
// sessions were from Sep 20, so the cap was all "now". Keep a hard size limit, but
// never drop a local day that still has sessions — take each day's largest first,
// then fill the rest by bytes.
const SESSION_LIMIT = 2000;

function capSessions(sessions, limit = SESSION_LIMIT) {
  const list = sessions || [];
  if (list.length <= limit) return list;
  const byDay = new Map();
  for (const s of list) {
    const key = zonedDateKey(s.start);
    const bucket = byDay.get(key);
    if (bucket) bucket.push(s);
    else byDay.set(key, [s]);
  }
  const picked = [];
  const seen = new Set();
  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [, bucket] of days) {
    if (picked.length >= limit) break;
    bucket.sort((a, b) => b.bytes - a.bytes);
    const top = bucket[0];
    picked.push(top);
    seen.add(top);
  }
  const rest = list.filter((s) => !seen.has(s)).sort((a, b) => b.bytes - a.bytes);
  for (const s of rest) {
    if (picked.length >= limit) break;
    picked.push(s);
  }
  return picked.sort((a, b) => b.start - a.start);
}

function aggregateApps(rows, maps) {
  const byApp = new Map();
  for (const r of rows) {
    const key = canonicalAppId(r.appId, r.catId, maps);
    const cur = byApp.get(key) || {
      appId: key,
      catId: r.catId,
      bytesRx: 0,
      bytesTx: 0,
      totalBytes: 0,
      activitySeconds: 0,
    };
    cur.bytesRx += r.bytesRx;
    cur.bytesTx += r.bytesTx;
    cur.totalBytes += r.totalBytes;
    cur.activitySeconds += r.activitySeconds;
    byApp.set(key, cur);
  }
  return [...byApp.values()]
    .map((r) => ({
      ...r,
      app: appName(r.appId, r.catId, maps),
      category: catName(r.catId, maps),
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes);
}

function aggregateCats(rows, maps) {
  const byCat = new Map();
  for (const r of rows) {
    const cur = byCat.get(r.catId) || { catId: r.catId, bytesRx: 0, bytesTx: 0, totalBytes: 0 };
    cur.bytesRx += r.bytesRx;
    cur.bytesTx += r.bytesTx;
    cur.totalBytes += r.totalBytes;
    byCat.set(r.catId, cur);
  }
  return [...byCat.values()]
    .map((r) => ({ ...r, category: catName(r.catId, maps) }))
    .sort((a, b) => b.totalBytes - a.totalBytes);
}

function aggregateClients(rows) {
  const byMac = new Map();
  for (const r of rows) {
    const cur = byMac.get(r.mac) || { mac: r.mac, name: r.name, totalBytes: 0, bytesRx: 0, bytesTx: 0 };
    cur.totalBytes += r.totalBytes;
    cur.bytesRx += r.bytesRx;
    cur.bytesTx += r.bytesTx;
    if (r.name) cur.name = r.name;
    byMac.set(r.mac, cur);
  }
  return [...byMac.values()].sort((a, b) => b.totalBytes - a.totalBytes);
}

async function ensureDpi() {
  const cached = db.dpiMaps();
  const last = Number(db.metaGet("dpi_at") || 0);
  if (Date.now() - last < 12 * 60 * 60 * 1000 && Object.keys(cached.apps).length > 50) {
    return cached;
  }
  const catalog = await unifi.listDpiCatalog();
  db.saveDpi(catalog.apps, catalog.cats);
  db.metaSet("dpi_at", Date.now());
  return db.dpiMaps();
}

function mergeClients(online, stored, traffic) {
  const map = new Map();
  for (const c of stored) {
    map.set(c.mac, {
      ...c,
      blocked: Boolean(c.blocked),
      online: false,
    });
  }
  for (const item of traffic) {
    const mac = item.client.mac;
    if (!mac) continue;
    const prev = map.get(mac) || { mac };
    map.set(mac, {
      ...prev,
      mac,
      name: item.client.name || prev.name,
      hostname: item.client.hostname || prev.hostname,
      type: item.client.wired ? "WIRED" : prev.type || "WIRELESS",
      online: prev.online || false,
      blocked: Boolean(prev.blocked),
    });
  }
  for (const c of online) {
    const prev = map.get(c.mac) || {};
    map.set(c.mac, { ...prev, ...c, online: true });
  }
  return [...map.values()]
    .filter((c) => c.mac)
    .sort((a, b) => String(a.name || a.mac).localeCompare(String(b.name || b.mac)));
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/clients", async (req, res) => {
  try {
    const scope = req.query.scope || "online";
    // Blocked state comes from the full client list, because a blocked device is
    // usually not associated and so is absent from the connected list. A failure here
    // must not take the whole page down — the list is still useful without it.
    const [online, maps, blockedMacs] = await Promise.all([
      unifi.listConnectedClients(),
      ensureDpi(),
      unifi.listBlockedMacs().catch((err) => {
        logError("GET /api/clients blocked", err);
        return new Set();
      }),
    ]);
    db.saveClients(online);
    let traffic = [];
    if (scope !== "online") {
      const end = Date.now();
      traffic = await unifi.getTraffic(end - 7 * 86400000, end);
      db.saveClients(
        traffic.map((t) => ({
          mac: t.client.mac,
          name: t.client.name,
          hostname: t.client.hostname,
          type: t.client.wired ? "WIRED" : "WIRELESS",
          lastSeen: Date.now(),
          blocked: false,
        }))
      );
    }
    const clients = mergeClients(online, db.listStoredClients(), traffic).map((c) => ({
      ...c,
      blocked: blockedMacs.has(String(c.mac).toLowerCase()) || Boolean(c.blocked),
    }));
    const filtered = scope === "online" ? clients.filter((c) => c.online) : clients;
    const categories = Object.entries(maps.cats)
      .map(([id, name]) => ({ id: Number(id), name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ clients: filtered, onlineCount: online.length, categories });
  } catch (err) {
    sendError(res, "GET /api/clients", err);
  }
});

// Keyed by MAC, not the Integration client id: the endpoint that can actually block
// takes a MAC (see unifi.setClientBlocked).
app.post("/api/clients/:mac/block", async (req, res) => {
  try {
    const blocked = Boolean(req.body?.blocked);
    const result = await unifi.setClientBlocked(req.params.mac, blocked);
    res.json({ ok: true, blocked: result.blocked });
  } catch (err) {
    logError("POST /api/clients/block", err);
    res.status(err.status || 500).json({ error: err.message, detail: err.body });
  }
});

app.get("/api/apps", (req, res) => {
  try {
    res.json({ apps: db.searchApps(req.query.q || "") });
  } catch (err) {
    sendError(res, "GET /api/apps", err);
  }
});

const appShell = { hide: false, quit: false };

app.get("/api/settings", (_req, res) => {
  const s = db.publicConnectionSettings();
  res.json({
    ...s,
    tz,
    hasPassword: auth.hasPassword(),
    // Only whether a read-only access key exists and since when, never the key (UU-C-204).
    accessKeyCreated: auth.hasToken() ? auth.tokenCreated() : null,
    accessKeyScope: auth.hasToken() ? auth.tokenScope() : null,
    // The owner chose to run without a login (UU-C-082).
    loginDisabled: db.getSetting("login_disabled", "") === "1",
    serverMode: SERVER_MODE,
    // First run: no API key yet, or a LAN server with neither a password nor an explicit
    // choice to run without one.
    needsSetup: !s.hasApiKey || (SERVER_MODE && !auth.hasPassword() && db.getSetting("login_disabled", "") !== "1"),
  });
});

app.post("/api/login", (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || "?";
  if (auth.lockedOut(ip)) return res.status(429).json({ error: "Too many attempts — try again in 5 minutes" });
  if (!auth.hasPassword() || !auth.checkPassword(req.body?.password)) {
    auth.recordFailure(ip);
    return res.status(401).json({ error: "Wrong password" });
  }
  auth.clearFailures(ip);
  auth.startSession(res);
  res.json({ ok: true });
});

// Make (or replace) the read-only access key; the only time it is ever shown (UU-C-204).
// The key itself cannot reach these: it is refused for anything but GET.
app.post("/api/access-key", (req, res) => {
  if (!auth.hasPassword()) return res.status(409).json({ error: "Set a login password first: without one the dashboard is open anyway" });
  const key = auth.newToken(req.body?.scope === "full" ? "full" : "read");
  res.json({ key, created: auth.tokenCreated(), scope: auth.tokenScope() });
});
app.delete("/api/access-key", (_req, res) => {
  auth.clearToken();
  res.json({ ok: true });
});

// For scripts and assistants (UU-C-227): the API described, and the same routes as MCP tools.
app.get("/api/openapi.json", (_req, res) => res.json(apispec.openapi(process.env.APP_VERSION)));
app.post("/mcp", (req, res) => {
  // DNS rebinding: a web page may not drive this from the owner's browser.
  const origin = req.headers.origin;
  if (origin && !LOOPBACK_ORIGIN.test(origin)) {
    let same = false;
    try {
      same = new URL(origin).host === req.headers.host;
    } catch {}
    if (!same) return res.status(403).json({ error: "origin not allowed" });
  }
  const canWrite = !req.keyScope || req.keyScope === "full";
  mcpPost(req, res, { canWrite, version: process.env.APP_VERSION }).catch((err) => sendError(res, "POST /mcp", err));
});
app.all("/mcp", (_req, res) => res.status(405).set("Allow", "POST").json({ error: "POST JSON-RPC here; there is no event stream" }));

app.post("/api/logout", (_req, res) => {
  auth.endSession(res);
  res.json({ ok: true });
});

// Set or change the login password. Changing needs the current one; setting the first one
// does not (that is the first-run setup).
app.post("/api/password", (req, res) => {
  const { current, password } = req.body || {};
  if (auth.hasPassword() && !auth.checkPassword(current)) return res.status(403).json({ error: "Current password is wrong" });
  if (String(password || "").length < 8) return res.status(400).json({ error: "Use at least 8 characters" });
  auth.setPassword(password);
  db.setSetting("login_disabled", "");
  auth.startSession(res);
  res.json({ ok: true, hasPassword: true });
});

// Run without a login (UU-C-082), chosen by the owner: in the first-run setup, or later by
// removing the password (which needs the current one). Anyone on the network can then open
// the dashboard — and block devices — so the UI says so where the choice is made.
app.post("/api/login-mode", (req, res) => {
  if (auth.hasPassword()) return res.status(409).json({ error: "Remove the password in Settings first" });
  db.setSetting("login_disabled", req.body?.disabled ? "1" : "");
  res.json({ ok: true, loginDisabled: Boolean(req.body?.disabled) });
});

app.post("/api/password/remove", (req, res) => {
  if (auth.hasPassword() && !auth.checkPassword(req.body?.current)) return res.status(403).json({ error: "Current password is wrong" });
  auth.clearPassword();
  db.setSetting("login_disabled", "1");
  auth.endSession(res);
  res.json({ ok: true, hasPassword: false, loginDisabled: true });
});

app.put("/api/settings", (req, res) => {
  try {
    const body = req.body || {};
    if (body.tz) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: body.tz });
      } catch {
        return res.status(400).json({ error: `Unknown timezone: ${body.tz}` });
      }
    }
    db.applyConnectionSettings(body);
    if (body.tz) {
      tz = body.tz;
      setZone(tz);
    }
    if (body.groupGuests != null) db.setSetting("group_guests", body.groupGuests ? "1" : "0");
    // Off also forgets what was looked up (UU-C-367).
    if (body.nameAddresses != null) {
      db.setSetting("name_addresses", body.nameAddresses ? "1" : "0");
      if (!body.nameAddresses) db.clearAddressNames();
      addresses.forget();
      if (body.nameAddresses) nameAddresses();
    }
    if (body.snapshotMinutes != null && body.snapshotMinutes !== "") {
      snapshotMinutes = db.clampMinutes(db.getSetting("snapshot_minutes", "5"));
      if (snapshotTimer) {
        clearInterval(snapshotTimer);
        snapshotTimer = setInterval(runSnapshot, snapshotMinutes * 60 * 1000);
      }
    }
    db.persistConnectionFile(db.readConnectionSettings());
    siem.configure();
    res.json({ ok: true, ...db.publicConnectionSettings() });
  } catch (err) {
    sendError(res, "PUT /api/settings", err);
  }
});

app.post("/api/app/tray", (req, res) => {
  const enabled = req.body?.enabled !== false;
  db.applyConnectionSettings({ trayMode: enabled });
  if (req.body?.hide) appShell.hide = true;
  res.json({ ok: true, trayMode: enabled });
});

app.get("/api/app/poll", (_req, res) => {
  const hide = appShell.hide;
  const quit = appShell.quit;
  appShell.hide = false;
  appShell.quit = false;
  res.json({
    hide,
    quit,
    trayMode: db.getSetting("tray_mode", "0") === "1",
  });
});

app.post("/api/shutdown", (_req, res) => {
  // In a container this would stop the dashboard for everyone from any browser.
  if (SERVER_MODE) {
    res.status(403).json({ error: "Shutdown is disabled in server mode — stop the container in Unraid" });
    return;
  }
  appShell.quit = true;
  res.json({ ok: true });
  setTimeout(() => process.exit(0), 400);
});

// Gateway/WAN strip, equipment health, Wi-Fi quality, threats (UU-C-056). SQLite only —
// like /api/report, these never wait on UniFi.
// UniFi's versions (UU-C-229), as last read by the main thread.
function unifiVersions() {
  const v = health.storedVersions();
  return v.network ? { network: v.network, previousNetwork: v.previousNetwork || null, os: v.os || null, stats: v.stats || null, updateAvailable: Boolean(v.updateAvailable), checkedAt: v.checkedAt || null } : null;
}
app.get("/api/gateway", (_req, res) => {
  try {
    res.json({ ...insights.gatewayStatus(), unifi: unifiVersions(), poll: health.state });
  } catch (err) {
    sendError(res, "GET /api/gateway", err);
  }
});

app.get("/api/equipment", (req, res) => {
  try {
    const { start, end } = rangeFor(req.query);
    res.json({ start, end, tz, ...insights.equipment(start, end) });
  } catch (err) {
    sendError(res, "GET /api/equipment", err);
  }
});

app.get("/api/wifi", (req, res) => {
  try {
    const { start, end } = rangeFor(req.query);
    const mac = String(req.query.mac || "").toLowerCase();
    res.json({ start, end, tz, ...(mac ? insights.wifiClient(start, end, mac, tz) : ((stats) => ({ ...insights.wifiList(start, end, stats), wired: insights.wiredList(start, end, stats).clients }))(insights.deviceStats(start, end))) });
  } catch (err) {
    sendError(res, "GET /api/wifi", err);
  }
});

// UniFi writes resolved hosts as "<ip>_<name>": the name, and the address apart.
const splitHost = (raw) => {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})[._](.+)$/.exec(String(raw || ""));
  return m ? { name: m[2], ip: m[1] } : { name: raw || "unknown", ip: /^\d{1,3}(\.\d{1,3}){3}$/.test(String(raw || "")) ? raw : null };
};

// A blocked connection keeps the rule name UniFi gave it: the connection records carry rules'
// current names, and System Log events are mapped to them by id (UU-C-185). Only a connection
// with no rule name, or just a type label (FIREWALL), takes the name of a firewall event for the
// same device (±3 min) (UU-C-155). Taking any nearby event's name relabelled a device's blocks by
// one rule with another rule that fired at the same time ("Apple Full Block" read "Kids Wi-Fi
// Blocks"). Returns (row with mac, policy, first/last or t) -> rule name.
const TYPE_LABEL = /^(FIREWALL|[A-Z]+_[A-Z_]+)( \+ (FIREWALL|[A-Z]+_[A-Z_]+))*$/;
function systemLogRuleNames(items, nameOf) {
  const fw = items
    .filter((i) => i.kind === "Firewall block" && i.policy)
    .map((i) => ({ mac: String(i.detail?.source?.mac || "").toLowerCase() || null, name: i.source, ts: i.ts, policy: i.policy }));
  // Renamed rules: blocks stored under the old name read the current one.
  let renames = new Map();
  try {
    renames = new Map(JSON.parse(db.getSetting("policy_renames", "[]")));
  } catch {
    /* none known */
  }
  for (const i of items) if (i.logged && i.policy && i.logged !== i.policy) renames.set(i.logged, i.policy);
  return (r) => {
    const own = renames.get(r.policy) || r.policy;
    if (own && !TYPE_LABEL.test(own)) return own;
    const a = (r.first ?? r.t) - 180e3;
    const b = (r.last ?? r.t) + 180e3;
    const ev = fw.find((e) => (e.mac ? e.mac === r.mac : e.name === nameOf(r.mac)) && e.ts >= a && e.ts <= b);
    return ev ? ev.policy : r.policy || null;
  };
}

// One list of blocks (UU-C-156). Two sources described the same thing: the System Log writes one
// event per burst ("rule X blocked the iPad, 17 attempts") and the connection records hold every
// blocked connection of it. An incident is one device blocked by one rule in one burst (a quiet
// gap of 15 minutes starts a new one); a firewall event that falls inside it is attached, so it is
// one line. Intrusions (IPS) stay their own lines; ad and tracker blocks are summarised apart.
const INCIDENT_GAP_MS = 15 * 60e3;
const isAdBlock = (r) => (r.policy ? /ad.?block|tracker/i.test(r.policy) : String(r.service || "").toUpperCase() === "DNS");

function buildIncidents(start, end) {
  const have = flowstore.dayInfo();
  const nameOf = insights.names();
  const sys = insights.threats(start, end, { all: true });
  const marked = expected.marked();
  const ruleOf = systemLogRuleNames(sys.items, nameOf);
  // Ad and tracker blocks counted per device and per site, in first-seen order.
  const ads = { total: 0, macs: new Map(), sites: new Map() };
  // The device's current incident per rule, and per site for ads. Rows come device by device.
  const openRules = new Map();
  const openAds = new Map();
  let device = null;
  const hosts = new Map();
  const hostOf = (raw) => {
    let h = hosts.get(raw);
    if (!h) hosts.set(raw, (h = splitHost(raw)));
    return h;
  };
  const incidents = [];
  const adIncidents = [];
  for (const [t, mac, domain, addr, service, policy] of flowstore.blockedAll(dayKeysForRange(start, end).filter((d) => have.has(d)), start, end)) {
    if (mac !== device) {
      device = mac;
      openRules.clear();
      openAds.clear();
    }
    const { name, ip } = hostOf(domain && domain !== "unknown" ? domain : addr);
    // Ad and tracker blocks: one incident per device and blocked site per burst (UU-C-160).
    const ad = isAdBlock({ policy, service });
    if (ad) {
      ads.total += 1;
      ads.macs.set(mac, (ads.macs.get(mac) || 0) + 1);
      const site = ads.sites.get(name) || { n: 0, macs: new Set() };
      site.n += 1;
      site.macs.add(mac);
      ads.sites.set(name, site);
    }
    const rule = ad ? policy || "Ad Blocking" : ruleOf({ mac, policy, t, first: t, last: t });
    const open = ad ? openAds : openRules;
    const k = ad ? name : rule || "";
    let inc = open.get(k);
    if (!inc || t - inc.last > INCIDENT_GAP_MS) {
      inc = { kind: ad ? "ad" : "rule", mac, rule, first: t, last: t, n: 0, sites: new Map(), addrs: new Map(), services: new Set(), event: null };
      open.set(k, inc);
      (ad ? adIncidents : incidents).push(inc);
    }
    inc.n += 1;
    inc.last = Math.max(inc.last, t);
    inc.sites.set(name, (inc.sites.get(name) || 0) + 1);
    if (ip || addr) inc.addrs.set(ip || addr, (inc.addrs.get(ip || addr) || 0) + 1);
    if (service) inc.services.add(service);
  }
  // Attach firewall events; the ones with no connection records become their own incidents.
  for (const it of sys.items) {
    if (it.kind === "Threat blocked") {
      const mac = it.mac;
      // From outside to the device: the other end is the outside address, not the device.
      const other = it.detail?.inbound ? it.detail.destination.ip : it.target;
      // The blocked connection behind it is the same intrusion, not a block by a rule
      // ("CINS Army Reputation List" is the IPS list that matched) (UU-C-183).
      const pol = it.detail?.policy;
      const dup = pol && mac ? incidents.findIndex((x) => x.kind === "rule" && !x.event && x.mac === mac && x.rule === pol && it.ts >= x.first - 180e3 && it.ts <= x.last + 180e3) : -1;
      if (dup >= 0) incidents.splice(dup, 1);
      incidents.push({ kind: "intrusion", mac, deviceName: it.source, rule: it.signature || it.policy || null, first: it.ts, last: it.ts, n: it.detail?.traffic?.count || 1, sites: new Map([[(it.detail?.inbound ? other : it.domain || it.target) || "unknown", 1]]), addrs: new Map(other && IPV4_RE.test(other) ? [[other, 1]] : []), services: new Set(), event: it });
      continue;
    }
    const mac = it.mac;
    const inc = incidents.find((x) => x.kind === "rule" && !x.event && x.rule === it.policy && (mac ? x.mac === mac : nameOf(x.mac) === it.source) && it.ts >= x.first - 180e3 && it.ts <= x.last + 180e3);
    if (inc) inc.event = it;
    else incidents.push({ kind: "rule", mac, deviceName: it.source, rule: it.policy, first: it.ts, last: it.ts, n: it.detail?.traffic?.count || 1, sites: new Map([[it.detail?.destination?.domain || it.target || "unknown", 1]]), addrs: new Map(it.target && IPV4_RE.test(it.target) ? [[it.target, 1]] : []), services: new Set(), event: it });
  }
  // UniFi names your own equipment by its address: a scan of the gateway from outside (UU-C-395).
  const own = (site) => (/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(site) ? nameOf(site) || site : site);
  const shape = (x) => {
      const sites = [...x.sites].sort((a, b) => b[1] - a[1]).map(([name, n]) => [own(name), n]);
      const inbound = !x.mac && !x.deviceName && sites[0] && !x.sites.has(sites[0][0]);
      return {
        id: x.event?.uid || `${x.kind}|${x.mac}|${x.rule || ""}|${sites[0]?.[0] || ""}|${x.first}`,
        kind: x.kind,
        mac: x.mac,
        device: x.mac ? nameOf(x.mac) : x.deviceName || (inbound ? "From outside" : "unknown device"),
        rule: x.rule || null,
        first: x.first,
        last: x.last,
        n: x.n,
        sites: sites.slice(0, 12).map(([name, n]) => ({ name, n })),
        siteCount: sites.length,
        addresses: [...x.addrs].sort((a, b) => b[1] - a[1]).map(([ip, n]) => ({ ip, n })),
        services: [...x.services],
        // Every outside address behind it is one the owner expects (UU-C-394).
        expected: marked.size > 0 && (Boolean(x.event?.expected) || (x.addrs.size > 0 && [...x.addrs.keys()].every((ip) => marked.has(ip)))),
        event: x.event || null,
      };
  };
  const adList = adIncidents.map(shape).sort((a, b) => b.last - a.last);
  const list = incidents.map(shape).sort((a, b) => b.last - a.last);
  return { sys, list, ads, adList, nameOf };
}

app.get("/api/threats", (req, res) => {
  try {
    const { start, end } = rangeFor(req.query);
    const { sys, list, ads, adList, nameOf } = buildIncidents(start, end);
    // The page counts and pages through everything; a program gets the newest 500 unless it asks
    // for more. The totals are always of the whole period (UU-C-395).
    const limit = Math.min(20000, Math.max(1, Math.floor(Number(req.query.limit)) || 500));
    res.json({
      start,
      end,
      tz,
      incidents: list.slice(0, limit),
      incidentTotal: list.length,
      truncated: list.length > limit,
      intrusions: list.filter((x) => x.kind === "intrusion" && !x.expected).length,
      ruleBlocks: list.filter((x) => x.kind === "rule" && !x.expected).length,
      expected: expected.list(),
      threatsWithoutSignature: sys.threatsWithoutSignature,
      adBlocks: {
        total: ads.total,
        incidents: adList.slice(0, limit),
        incidentTotal: adList.length,
        truncated: adList.length > limit,
        devices: [...ads.macs].sort((a, b) => b[1] - a[1]).map(([m, n]) => ({ mac: m, device: nameOf(m), n })),
        domains: [...ads.sites].sort((a, b) => b[1].n - a[1].n).slice(0, 15).map(([domain, x]) => ({ domain, n: x.n, devices: x.macs.size })),
      },
    });
  } catch (err) {
    sendError(res, "GET /api/threats", err);
  }
});

// Mark an outside address as expected, or take that back (UU-C-394). Not for access keys: a program
// should not be able to quiet a warning.
app.post("/api/threats/expected", (req, res) => {
  try {
    if (req.body?.expected === false) expected.unmark(req.body?.ip);
    else expected.mark(req.body?.ip, req.body?.reason);
    res.json({ ok: true, expected: expected.list() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---- Views of the redesigned interface (UU-C-087), read-only like /api/report -------------
function dayContext(query) {
  const todayKey = zonedDateKey(Date.now());
  // The last N days up to now (Home's ranges, UU-C-094; 90 since UU-C-211).
  const days = Number(query.days);
  if ([3, 7, 14, 30, 90].includes(days)) {
    const start = zonedMidnight(addDays(todayKey, -(days - 1)));
    const now = Date.now();
    return { date: todayKey, days, today: false, bundle: cache.readDays(dayKeysForRange(start, now)), start, end: now, now };
  }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(query.date || "")) ? String(query.date) : todayKey;
  const range = rangeFor({ period: "custom", date });
  const bundle = cache.readDays([date]);
  return { date, today: date === todayKey, bundle, start: range.start, end: range.end, now: Date.now() };
}

async function regroupOldDays(now) {
  const changed = await cache.regroupOldDays(zonedMidnight(addDays(zonedDateKey(now), -(FETCH_DAYS - 1))));
  for (const day of changed) {
    const rows = day.traffic.map((c) => ({ mac: String(c.client.mac).toLowerCase(), rx: c.usage.reduce((n, u) => n + u.bytesRx, 0), tx: c.usage.reduce((n, u) => n + u.bytesTx, 0) }));
    db.replaceDailyDevice(day.dayKey, rows);
  }
}

// The last 7 days and today against UniFi's second count (UU-C-329), after each hourly read of it.
let selfCheckedAt = 0;
async function selfCheck(now) {
  const { at, hours, macs } = health.engineHours;
  if (!at || at === selfCheckedAt) return;
  // UniFi's own list, for the devices removed there (UU-F-220).
  const known = new Map((await unifi.getKnownClients()).map((c) => [String(c.mac || "").toLowerCase(), (Number(c.first_seen) || 0) * 1000]));
  const today = zonedDateKey(now);
  const off = [];
  let checked = 0;
  for (const day of cache.readDays(dayKeysForRange(zonedMidnight(addDays(today, -7)), now)).perDay) {
    const buckets = cache.readDays([day.dayKey]).buckets;
    const r = checkDay({ ...day, buckets }, hours, now, { known, macs });
    if (!r) continue;
    checked += 1;
    if (isOff(r)) off.push({ day: day.dayKey, start: day.start, ...r });
  }
  selfCheckedAt = at;
  db.setSetting("selfcheck", JSON.stringify({ at, checked, off }));
  console.log(`selfcheck ${checked} days, off: ${off.map((o) => `${o.day} (${o.hours.length} h)`).join(", ") || "none"}`);
}

app.get("/api/day", (req, res) => {
  try {
    const ctx = dayContext(req.query);
    res.json({ date: ctx.date, today: ctx.today, tz, start: ctx.start, end: ctx.end, lostSpans: lostSpansFor(ctx.bundle, ctx.start, ctx.end), ...views.dayGrid({ ...ctx, blocks: buildIncidents(ctx.start, ctx.end).list }) });
  } catch (err) {
    sendError(res, "GET /api/day", err);
  }
});

// What happened in one hour (UU-C-352), for one device or the whole network, oldest first: what the
// Timeline's marks stand for. Traffic comes from /api/report.
app.get("/api/day/hour", (req, res) => {
  try {
    const from = Number(req.query.from);
    const to = Number(req.query.to);
    if (!(from > 0 && to > from && to - from <= 86400e3)) return res.status(400).json({ error: "from and to required, at most a day apart" });
    const mac = req.query.mac ? String(req.query.mac).toLowerCase() : null;
    const nameOf = insights.names();
    const events = insights.linkMoments(from, to, mac).map((e) => ({ ...e, mac: String(e.mac).toLowerCase() }));
    for (const f of wifijoins.attempts(from, to, mac)) events.push({ kind: "fail", ...f });
    for (const x of buildIncidents(from, to).list) {
      if (mac && x.mac !== mac) continue;
      events.push({ kind: "block", ts: x.first, last: x.last, mac: x.mac, device: x.device, n: x.n, id: x.id, intrusion: x.kind === "intrusion", rule: x.rule, category: x.event?.detail?.category || null, sites: x.sites.map((s) => s.name) });
    }
    events.sort((a, b) => a.ts - b.ts);
    res.json({ from, to, mac, events: events.map((e) => ({ device: e.mac ? nameOf(e.mac) : null, ...e })) });
  } catch (err) {
    sendError(res, "GET /api/day/hour", err);
  }
});

// Hidden findings (UU-C-189): "don't show this again for this device". A finding is known by its
// id without the period or time at the end ("link-<mac>", "alert-<rule>", "burst-<mac>"), and
// comes back if it turns more serious than when it was hidden (info < warn < bad).
const LEVELS = { info: 0, warn: 1, bad: 2 };
const hideKeyOf = (f) => String(f.id).replace(/-(\d{10,}|\d{4}-\d{2}-\d{2})$/, "");
function hiddenFindings() {
  try {
    return new Map(JSON.parse(db.getSetting("hidden_findings", "[]")).map((h) => [h.key, h]));
  } catch {
    return new Map();
  }
}

app.post("/api/findings/hidden", (req, res) => {
  const key = String(req.body?.key || "").slice(0, 200);
  const level = LEVELS[req.body?.level] != null ? req.body.level : "info";
  if (!key) return res.status(400).json({ error: "key required" });
  const all = hiddenFindings();
  if (req.body?.hidden === false) all.delete(key);
  else all.set(key, { key, level, title: String(req.body?.title || "").slice(0, 200), at: Date.now() });
  db.setSetting("hidden_findings", JSON.stringify([...all.values()]));
  res.json({ ok: true, hidden: all.size });
});

// Pinned devices (UU-C-289): the owner's shortlist, shown in the sidebar on every screen and
// browser. Order is the owner's; at most 30.
const MAC_OK = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
function pinnedDevices() {
  try {
    const v = JSON.parse(db.getSetting("pinned_devices", "[]"));
    return Array.isArray(v) ? v.filter((m) => MAC_OK.test(m)) : [];
  } catch {
    return [];
  }
}
app.get("/api/pins", (req, res) => {
  const names = insights.names();
  res.json({ pins: pinnedDevices().map((mac) => ({ mac, name: names(mac) || mac })) });
});
app.post("/api/pins/:mac", (req, res) => {
  const mac = String(req.params.mac || "").toLowerCase();
  if (!MAC_OK.test(mac)) return res.status(400).json({ error: "mac required" });
  const pins = pinnedDevices().filter((m) => m !== mac);
  if (req.body?.pinned !== false) pins.push(mac);
  db.setSetting("pinned_devices", JSON.stringify(pins.slice(-30)));
  res.json({ ok: true, pinned: req.body?.pinned !== false, count: Math.min(30, pins.length) });
});

// "Did it help?" (UU-C-323): two weeks of samples, so worked out once an hour.
let changesMemo = { at: 0, list: [] };
function wifiChanges(now) {
  if (now - changesMemo.at < 3600e3 && now >= changesMemo.at) return changesMemo.list;
  let list = [];
  try {
    list = recentChanges(now, {
      radioSettings: db.radioSettings,
      usersOf: db.radioUsers,
      stats: (a, b, macs) => new Map(insights.wifiList(a, b, macs.length ? insights.deviceStats(a, b, macs) : []).clients.map((c) => [c.mac, c])),
      nameOf: insights.names(),
    });
  } catch (err) {
    logError("wifi changes", err);
  }
  changesMemo = { at: now, list };
  return list;
}

// Changes too new for a card (UU-C-391): on the current views, and on the day they were made.
function newWifiChanges(ctx) {
  try {
    if (ctx.now - ctx.end > 3 * 24 * 3600e3) return [];
    return newChangeNotes(ctx.now, db.radioSettings(ctx.now - 4 * 24 * 3600e3), { nameOf: insights.names(), clock: zonedClock, compared: wifiChanges(ctx.now) }).filter((f) => ctx.today || ctx.days || (f.ts >= ctx.start && f.ts < ctx.end));
  } catch (err) {
    logError("new wifi changes", err);
    return [];
  }
}

// What Overview looked at, so a quiet day says more than "nothing" (UU-C-382), and today's data
// against the same hours of the 7 days before. Those days no longer change: added up once a day.
let usualMemo = { day: null, list: [] };
function usualByNow(now) {
  const today = zonedDateKey(now);
  if (usualMemo.day !== today) {
    const list = [];
    for (let i = 1; i <= 7; i += 1) {
      const key = addDays(today, -i);
      const day = cache.readDays([key]);
      // A day with a lump (hours UniFi gave as one total) has no "so far".
      if (!day.buckets.length || day.buckets.some((b) => b[7] > 3600e3)) continue;
      const at = zonedMidnight(key);
      const hours = new Array(25).fill(0);
      for (const b of day.buckets) hours[Math.max(0, Math.min(24, Math.floor((b[0] - at) / 3600e3)))] += b[4] + b[5];
      list.push(hours);
    }
    usualMemo = { day: today, list };
  }
  if (usualMemo.list.length < 4) return null;
  const passed = (now - zonedMidnight(today)) / 3600e3;
  const sums = usualMemo.list.map((hours) => hours.reduce((n, v, h) => n + v * Math.max(0, Math.min(1, passed - h)), 0)).sort((a, b) => a - b);
  return sums[Math.floor(sums.length / 2)];
}
function overviewChecks(ctx, list, online, bytes) {
  const out = [];
  try {
    const has = (re, level = null) => list.filter((f) => re.test(String(f.id)) && (!level || f.level === level)).length;
    const s = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
    const wan = db.wanSamplesIn(ctx.start, Math.min(ctx.end, ctx.now + 1));
    if (wan.length) {
      const down = lineOutages(wan, Math.min(ctx.now, ctx.end)).filter((o) => o.minutes >= 10);
      out.push(internetCheck({ down, restarts: views.lastRestarts, clock: zonedClock, oneDay: !ctx.days }));
    }
    if (ctx.today || ctx.days) {
      const gear = db.latestDeviceSamples().filter((d) => ctx.now - d.ts < within(30 * 60e3, ctx.now));
      const off = gear.filter((d) => d.state !== 1);
      if (gear.length) out.push({ id: "equipment", ok: !off.length, text: off.length ? `${s(off.length, "UniFi device")} offline` : `All ${gear.length} UniFi devices online`, page: "network" });
    }
    const weak = has(/^wifi-/, "warn"), join = has(/^join-/);
    out.push({ id: "wifi", ok: !weak && !join, text: weak ? `${s(weak, "device")} on weak Wi-Fi` : join ? `${s(join, "device")} had trouble joining Wi-Fi` : "No device on weak Wi-Fi", page: "wifi" });
    const fresh = has(/^new-/);
    out.push({ id: "new", ok: !fresh, text: fresh ? s(fresh, "new device") : "No new devices", page: "devices" });
    const threats = has(/^threat-/);
    out.push({ id: "threats", ok: !threats, text: threats ? `${s(threats, "intrusion attempt")} blocked` : "No intrusion attempts", page: "security" });
    if (ctx.today) {
      const usual = usualByNow(ctx.now);
      if (usual > 50e6) {
        const x = bytes / usual;
        out.push({ id: "data", ok: x < 3, text: x >= 1.25 || x <= 0.75 ? `${x >= 1.25 ? `${x.toFixed(1)}× the data` : `${Math.round((1 - x) * 100)}% less data than`} ${x >= 1.25 ? "of a normal day by now" : "a normal day by now"}` : "About as much data as a normal day by now", page: "usage" });
      }
    }
  } catch (err) {
    logError("overview checks", err);
  }
  return out;
}

// Overview's feed. Also built right after each data change for today (prewarmOverview), so the
// first visit after a snapshot is instant too (UU-C-166).
// Server-Timing of the last Overview built here (UU-C-215).
let findingsTiming = "";
function findingsBody(query) {
  {
    const t0 = performance.now();
    const ctx = dayContext(query);
    const tCtx = performance.now();
    const maps = db.dpiMaps();
    const list = views.findings({
      ...ctx,
      lostSpans: lostSpansFor(ctx.bundle, ctx.start, ctx.end),
      clock: (ms) => zonedClock(ms),
      appName: (id, cat) => appName(canonicalAppId(id, cat, maps), cat, maps),
      catName: (cat) => catName(cat, maps),
      dayKey: zonedDateKey,
    });
    const totals = ctx.bundle.traffic.reduce((n, c) => n + c.usage.reduce((m, u) => m + (u.totalBytes || u.bytesRx + u.bytesTx), 0), 0);
    const totalDown = ctx.bundle.traffic.reduce((n, c) => n + c.usage.reduce((m, u) => m + u.bytesRx, 0), 0);
    const totalUp = ctx.bundle.traffic.reduce((n, c) => n + c.usage.reduce((m, u) => m + u.bytesTx, 0), 0);
    const wan = db.latestWanSample();
    const online = db.queryClientSamples(ctx.now - within(15 * 60e3, ctx.now), ctx.now + 1, null);
    const onlineMacs = new Map();
    for (const r of online) onlineMacs.set(r.mac, r.wired);
    const tFind = performance.now();
    const lt = views.lastThreats;
    const blocked = lt && lt.start === ctx.start && lt.end === ctx.end ? lt.total : insights.threats(ctx.start, ctx.end).total;
    const tBlocked = performance.now();
    const ms = (x) => Math.round(x);
    findingsTiming = [["context", tCtx - t0], ...views.lastTimings, ["blockedcount", tBlocked - tFind]].map(([n, d]) => `${n};dur=${ms(d)}`).join(", ");
    // Alert rules that fired in the period lead the feed (UU-C-114).
    let alerts = [];
    try {
      const rulesById = new Map(db.listAlertRules().map((r) => [r.id, r]));
      const firstDay = zonedDateKey(ctx.start);
      const lastDay = zonedDateKey(ctx.end - 1);
      const amount = (metric, v) =>
        metric === "time" ? (v >= 60 ? `${Math.floor(v / 60)}h${v % 60 ? ` ${v % 60}m` : ""}` : `${v}m`) : v >= 1e9 ? `${(v / 1e9).toFixed(1)} GB` : `${Math.round(v / 1e6)} MB`;
      alerts = db
        .alertEvents(firstDay)
        .filter((e) => e.day <= lastDay && rulesById.has(e.ruleId))
        .map((e) => {
          const rule = rulesById.get(e.ruleId);
          return {
            id: `alert-${e.ruleId}-${e.day}`,
            kind: "alert",
            level: "warn",
            ts: e.firedAt,
            title: `${ruleLabel(rule)} passed ${amount(rule.metric, rule.limit)}${rule.metric === "time" ? " of use" : ""}`,
            text: `${amount(rule.metric, e.value)} when NetLens checked at ${zonedClock(e.firedAt)}.`,
            alert: { mac: rule.mac, app: rule.app, cat: rule.cat, day: e.day },
          };
        });
    } catch (err) {
      logError("findings alerts", err); // never let alerts take the feed down
    }
    return {
      date: ctx.date,
      days: ctx.days || 1,
      today: ctx.today,
      tz,
      ...(() => {
        const hidden = hiddenFindings();
        const all = [...alerts, ...list, ...newWifiChanges(ctx)].map((f) => ({ ...f, hideKey: hideKeyOf(f) }));
        // A "Did it help?" card is hidden by its whole id, so the next change on that band shows again.
        const changes = ctx.today || ctx.days ? wifiChanges(ctx.now) : [];
        const gone = (c) => hidden.has(c.id);
        const off = (f) => hidden.has(f.hideKey) && LEVELS[f.level] <= LEVELS[hidden.get(f.hideKey).level];
        const shown = all.filter((f) => !off(f));
        // The same notes as cards, one per device, in three groups (UU-C-323).
        return { findings: shown, cards: cards(shown, { nameOf: insights.names(), when: views.whenWords(ctx.days, ctx.today) }), hidden: [...changes.filter(gone).map((c) => ({ id: c.id, title: `Did it help? ${c.title}`, level: "info", hideKey: c.id })), ...all.filter(off)], changes: changes.filter((c) => !gone(c)) };
      })(),
      checks: overviewChecks(ctx, list, onlineMacs.size, totals),
      now: {
        // With the WAN link speed, like the Network map's Internet box (UU-C-172).
        internet: wan
          ? {
              status: wan.status,
              isp: wan.isp,
              latency: wan.latency,
              link: db.latestDeviceSamples().find((d) => /udm|ugw|uxg/.test(d.type || ""))?.data?.uplink?.speed ?? null,
              ip: wan.data?.ip || null,
              availability: wan.availability ?? null, // % up, UniFi's own WAN monitor
              rxRate: wan.rx_rate ?? null, // bytes/s right now
              txRate: wan.tx_rate ?? null,
            }
          : null,
        online: { total: onlineMacs.size, wired: [...onlineMacs.values()].filter(Boolean).length },
        trafficBytes: totals,
        trafficDown: totalDown,
        trafficUp: totalUp,
        blocked,
      },
    };
  }
}

app.get("/api/findings", (req, res) => {
  try {
    const body = findingsBody(req.query);
    if (findingsTiming) res.set("Server-Timing", findingsTiming);
    res.json(body);
  } catch (err) {
    sendError(res, "GET /api/findings", err);
  }
});

app.get("/api/network", (req, res) => {
  try {
    const now = Date.now();
    // ?at=<ms>: the map as it was then (UU-C-213), within the 90 days of samples.
    const atRaw = Number(req.query.at);
    const at = Number.isFinite(atRaw) && atRaw > 0 ? Math.min(now, Math.max(now - 90 * 86400e3, atRaw)) : null;
    const bundle = cache.readDays([zonedDateKey(at ?? now)]);
    res.json({ tz, ts: now, unifi: unifiVersions(), ...views.networkMap({ bundle, now, at }), ...(at ? {} : { wanDays: wanDays(7, now) }) });
  } catch (err) {
    sendError(res, "GET /api/network", err);
  }
});

// The whole network over 1, 7, 30 or 90 days (UU-C-213): NetLens' samples, never UniFi.
app.get("/api/network/timeline", (req, res) => {
  try {
    const days = [1, 7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 1;
    res.json({ tz, ...insights.networkTimeline(days, Date.now()) });
  } catch (err) {
    sendError(res, "GET /api/network/timeline", err);
  }
});

// The Wi-Fi page (UU-C-239): access points' radios, devices, and the nearby networks that share
// their channels. The Internet page: availability, outages, latency and the busiest moments.
const AIR_DAYS = (q) => ([1, 7, 30].includes(Number(q)) ? Number(q) : 1);
// The internet line per day, newest first (UU-C-254): download and upload from the usage day files
// (the totals Overview shows), with the line's busiest moments, latency and time down.
function wanDays(n, now) {
  const today = zonedDateKey(now);
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const key = addDays(today, -i);
    const start = zonedMidnight(key);
    const end = Math.min(now, zonedMidnight(addDays(key, 1)));
    const day = cache.readDays([key]).perDay[0];
    let down = null;
    let up = null;
    if (day) {
      down = 0;
      up = 0;
      for (const c of day.traffic) for (const u of c.usage) {
        down += u.bytesRx || 0;
        up += u.bytesTx || 0;
      }
    }
    out.push({ day: key, start, end, down, up, ...airview.wanDayStats(start, end) });
  }
  return out;
}
// Firewall rules in plain words (UU-C-270), with how often each blocked something in 7 days.
app.get("/api/firewall", (req, res) => {
  try {
    const now = Date.now();
    const blocks = new Map();
    try {
      // The same 7 days as Protection's "7 days", so a rule's count matches what a click opens.
      const { start, end } = rangeFor({ period: "7d" });
      const { list } = buildIncidents(start, end);
      for (const x of list) {
        if (x.kind !== "rule" || !x.rule) continue;
        const b = blocks.get(x.rule) || { connections: 0, incidents: 0, devices: new Set() };
        b.connections += x.n || 0;
        b.incidents += 1;
        if (x.mac || x.device) b.devices.add(x.mac || x.device);
        blocks.set(x.rule, b);
      }
    } catch {
      /* the rules still show, without counts */
    }
    for (const b of blocks.values()) b.devices = b.devices.size;
    res.json({ tz, ...firewall.firewallSummary({ blocks, now }) });
  } catch (err) {
    sendError(res, "GET /api/firewall", err);
  }
});
app.get("/api/wifi/summary", (req, res) => {
  try {
    const days = AIR_DAYS(req.query.days);
    const now = Date.now();
    const w = airview.wifiSummary(now - days * 24 * 3600e3, now + 1);
    res.json({ tz, days, ...w, nearby: airview.nearbySummary(w.aps), advice: airview.channelAdvice(w.aps, now), radioAi: airview.radioAiSummary() });
  } catch (err) {
    sendError(res, "GET /api/wifi/summary", err);
  }
});
// Live traffic (UU-C-256): an event stream, read from UniFi every few seconds only while open.
app.get("/api/live", (req, res) => {
  if (VIEW_WORKER) return res.status(404).end();
  live.stream(req, res);
});
app.get("/api/internet", (req, res) => {
  try {
    const days = AIR_DAYS(req.query.days);
    const now = Date.now();
    res.json({ tz, ...airview.internetSummary(days, now), daily: wanDays(Math.max(7, days), now), lines: airview.linesSummary(now - days * 24 * 3600e3, now + 1) });
  } catch (err) {
    sendError(res, "GET /api/internet", err);
  }
});

// One switch, access point or gateway over time (UU-C-198): NetLens' samples, never UniFi.
app.get("/api/network/history", (req, res) => {
  try {
    const mac = String(req.query.mac || "").toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return res.status(400).json({ error: "mac required" });
    const days = [1, 7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 1;
    res.json({ tz, ...insights.deviceHistory(mac, days, Date.now()) });
  } catch (err) {
    sendError(res, "GET /api/network/history", err);
  }
});

// UniFi SIEM logs forwarded by syslog-ng (server/siem.js): listener status.
app.get("/api/siem", (_req, res) => {
  res.json(siem.status());
});

// Syslog lines NetLens does not use yet (UU-C-295), from memory: per program, newest first.
app.get("/api/siem/unparsed", (req, res) => {
  res.json(siem.unparsedLines({ prog: req.query.prog || null, q: req.query.q || null }));
});

app.get("/api/activity", (_req, res) => {
  try {
    res.json({ entries: activity.list() });
  } catch (err) {
    sendError(res, "GET /api/activity", err);
  }
});

app.get("/api/cache", (_req, res) => {
  const todayKey = zonedDateKey(Date.now());
  res.json({
    ...cache.status(),
    gaps: gapDays(),
    retainDays: cache.RETAIN_DAYS,
    fetchDays: FETCH_DAYS,
    snapshotMinutes,
    // Computed here because the server owns `tz`; the browser must not re-derive the
    // calendar day from its own clock (UTC slicing put the picker a day ahead).
    todayKey,
    oldestRetainedKey: addDays(todayKey, -(cache.RETAIN_DAYS - 1)),
  });
});

// Explicit opt-in to reach past FETCH_DAYS, for days missed while the app was closed.
// UniFi's own retention decides how much actually comes back.
app.post("/api/cache/backfill", async (_req, res) => {
  try {
    const gaps = gapDays();
    if (!gaps.length) {
      res.json({ ok: true, filled: 0, ...cache.status() });
      return;
    }
    await cache.warm(gaps.map(dayJob), { mode: "full" });
    res.json({ ok: true, filled: gaps.length, gaps, ...cache.status() });
  } catch (err) {
    sendError(res, "POST /api/cache/backfill", err);
  }
});

app.post("/api/cache/delta", async (req, res) => {
  try {
    const query = req.body || {};
    const jobs = defaultCacheJobs();
    // A custom date still gets its own day, but never past the FETCH_DAYS window —
    // older days stay readable from cache and are simply not refreshed.
    if (query.period) {
      const oldestFetchable = addDays(zonedDateKey(Date.now()), -(FETCH_DAYS - 1));
      const range = rangeFor(query);
      for (const dayKey of dayKeysForRange(range.start, range.end)) {
        if (dayKey < oldestFetchable) continue;
        if (!jobs.some((j) => j.dayKey === dayKey)) jobs.push(dayJob(dayKey));
      }
    }
    await cache.warm(jobs, { mode: "delta" });
    // "Refresh" means everything new (UU-C-148): System Log events, Wi-Fi joins, health and
    // presence too — the same snapshot the timer runs (it reuses one already running).
    await runSnapshot();
    // The firewall rules too (UU-C-315): otherwise read hourly, so a rule made a minute ago
    // stayed missing from Protection › Firewall rules after Refresh.
    if (await firewall.refreshFirewall().catch((err) => logError("refresh firewall", err))) dataChanged();
    res.json({ ok: true, mode: "delta", ...cache.status() });
  } catch (err) {
    sendError(res, "POST /api/cache/delta", err);
  }
});

app.post("/api/cache/refetch", async (_req, res) => {
  try {
    await cache.warm(defaultCacheJobs(), { mode: "full" });
    res.json({ ok: true, mode: "full", ...cache.status() });
  } catch (err) {
    sendError(res, "POST /api/cache/refetch", err);
  }
});

// ---- History export / import (UU-C-066) -----------------------------------------------
//
// One gzip file of JSON lines: a header, then every saved day (with its flows), then the
// rows of the history tables. Never settings, the API key or the password. Import merges:
// a day is added when missing or replaced when the file's copy holds more traffic; table
// rows are added when missing. Nothing on the request path talks to UniFi.
const HISTORY_FORMAT = "netlens-history";

app.get("/api/history/export", async (_req, res) => {
  const gz = zlib.createGzip({ level: 6 });
  try {
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", `attachment; filename="netlens-history-${zonedDateKey(Date.now())}.ndjson.gz"`);
    gz.pipe(res);
    const write = (obj) =>
      new Promise((resolve) => {
        if (gz.write(`${JSON.stringify(obj)}\n`)) resolve();
        else gz.once("drain", resolve);
      });
    await write({ format: HISTORY_FORMAT, version: 1, exportedAt: Date.now(), app: process.env.APP_VERSION || "dev", tz });
    let dayCount = 0;
    for (const day of cache.exportDays()) {
      await write({ type: "day", day });
      // A busy day has 150k+ flows: written in chunks so neither side holds it whole.
      if (day.flowsFollow) {
        for (const rows of flowstore.iterDay(day.dayKey)) await write({ type: "flows", dayKey: day.dayKey, rows });
      }
      dayCount += 1;
    }
    for (const table of db.HISTORY_TABLES) {
      for (const rows of db.exportTable(table)) await write({ type: "rows", table, rows });
    }
    gz.end();
    console.log(`history export: ${dayCount} day(s)`);
  } catch (err) {
    if (!res.headersSent) return sendError(res, "GET /api/history/export", err);
    logError("GET /api/history/export", err);
    res.destroy(err);
  }
});

app.post("/api/history/import", async (req, res) => {
  const tmp = path.join(databaseDir, `import-${Date.now()}.tmp`);
  try {
    await pipeline(req, fs.createWriteStream(tmp));
    const head = Buffer.alloc(2);
    const fd = fs.openSync(tmp, "r");
    fs.readSync(fd, head, 0, 2, 0);
    fs.closeSync(fd);
    const gzipped = head[0] === 0x1f && head[1] === 0x8b;
    const source = fs.createReadStream(tmp);
    const lines = readline.createInterface({ input: gzipped ? source.pipe(zlib.createGunzip()) : source, crlfDelay: Infinity });
    const days = { added: 0, replaced: 0, kept: 0, old: 0, busy: 0, bad: 0 };
    const rows = {};
    let header = null;
    // A day whose flows follow as chunks is held until its last chunk, then imported. Days
    // that will be kept or skipped do not collect their chunks at all.
    let held = null;
    const flush = () => {
      if (!held) return;
      days[held.take ? cache.importDay(held.day) : held.verdict] += 1;
      held = null;
    };
    for await (const line of lines) {
      if (!line.trim()) continue;
      const obj = JSON.parse(line);
      if (!header) {
        if (obj?.format !== HISTORY_FORMAT) {
          res.status(400).json({ error: "This is not a NetLens history file." });
          lines.close();
          source.destroy();
          return;
        }
        header = obj;
        continue;
      }
      if (obj.type === "flows") {
        if (held?.take && held.day.dayKey === obj.dayKey) for (const r of obj.rows || []) held.day.flows.push(r);
        continue;
      }
      flush();
      if (obj.type === "day") {
        const verdict = cache.importVerdict(obj.day);
        const take = verdict === "added" || verdict === "replaced";
        if (obj.day && obj.day.flowsFollow) obj.day.flows = [];
        held = { day: obj.day, verdict, take };
      } else if (obj.type === "rows") {
        rows[obj.table] = (rows[obj.table] || 0) + db.importRows(obj.table, obj.rows);
      }
    }
    flush();
    if (!header) return res.status(400).json({ error: "The file is empty." });
    activity.note("history", "A history file was imported.");
    console.log(`history import: days ${JSON.stringify(days)} rows ${JSON.stringify(rows)}`);
    res.json({ ok: true, exportedAt: header.exportedAt || null, days, rows, retainDays: cache.RETAIN_DAYS });
  } catch (err) {
    sendError(res, "POST /api/history/import", err);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

app.post("/api/log", (req, res) => {
  const body = req.body || {};
  logError(body.source || "ui", body.stack || body.message || "unknown", body.extra);
  res.json({ ok: true });
});

// The usage report (UU-C-114: a function so alert rules reuse exactly what Usage shows).
// Synchronous and UniFi-free by rule — see scripts/check-report-isolation.mjs.
// UU-C-178: sessions and the Apps table say where encrypted traffic went.
const PLUMBING_SESSION = /^(SSL\/TLS|Unidentified|QUIC|HTTPS?|DTLS)$/;
function sessionSites(domains) {
  const by = new Map();
  for (const d of domains || []) {
    if (!d || d === "unknown") continue;
    const { name, ip } = splitHost(d);
    if (/^[\d.:]+$/.test(name)) continue;
    const site = registrableDomain(name) || name;
    const x = by.get(site) || { name: site, addresses: new Set() };
    if (ip) x.addresses.add(ip);
    by.set(site, x);
  }
  return [...by.values()].map((x) => ({ name: x.name, addresses: x.addresses.size }));
}
// Where a session counted by UniFi went (UU-C-192). UniFi's usage data says which app and when; its
// connection records say where; nothing links the two. Taking whatever the device talked to at
// the time stamped one big transfer on every app running beside it, and listed local devices
// under internet traffic. Now a destination is only named when it fits: never on the local
// network, never more than 125% of the session's bytes, not claimed by an overlapping session of
// the device, and either named like the app (at least 2% of it) or, in a session of 50 MB or more,
// at least a quarter of it. Below 50 MB size proves nothing: many small connections are the same
// size, which read as "eBay: claude.ai". Best fits are placed first, a site named like the app
// before all.
const MATCH_MAX = 1.25;
const MATCH_MIN_NAMED = 0.02;
const MATCH_MIN_BY_SIZE = 0.25;
const MATCH_SIZE_FROM = 50e6;
const GENERIC_APP_WORD = /^(static|content|user|service|services|online|transfer|calling|update|updates|video|file|files|apis|store|mobile|news|mail|cloud|http|https|quic|unidentified|wi-fi|wifi|with)$/;
function matchDestinations(sessions, lookup) {
  const pairs = [];
  for (const s of sessions) {
    const sites = new Map();
    for (const { domain, bytes } of lookup(s)) {
      if (!domain || domain === "unknown" || localHostName(domain)) continue;
      const { name } = splitHost(domain);
      const site = registrableDomain(name) || name;
      const x = sites.get(site) || { site, ip: /^[\d.:]+$/.test(name), bytes: 0, raw: [] };
      x.bytes += bytes;
      x.raw.push(domain);
      sites.set(site, x);
    }
    const words = (String(s.app || "").toLowerCase().match(/[a-z0-9]{4,}/g) || []).filter((w) => !GENERIC_APP_WORD.test(w));
    for (const x of sites.values()) {
      if (x.bytes > MATCH_MAX * s.bytes) continue;
      const named = words.some((w) => x.site.includes(w));
      const fits = named ? x.bytes >= MATCH_MIN_NAMED * s.bytes : s.bytes >= MATCH_SIZE_FROM && x.bytes >= MATCH_MIN_BY_SIZE * s.bytes;
      if (fits) pairs.push({ s, ...x, named, off: Math.abs(Math.log(x.bytes / s.bytes)) });
    }
    s.matched = [];
    s.matchedBytes = 0;
  }
  pairs.sort((a, b) => b.named - a.named || a.off - b.off);
  const claimed = new Map();
  for (const p of pairs) {
    const { s } = p;
    if (s.matched.length >= 3 || s.matchedBytes + p.bytes > MATCH_MAX * s.bytes) continue;
    const key = `${s.mac}|${p.site}`;
    const taken = claimed.get(key) || [];
    if (taken.some((o) => s.start <= o.end && o.start <= s.end)) continue;
    claimed.set(key, [...taken, s]);
    s.matched.push(p);
    s.matchedBytes += p.bytes;
  }
  for (const s of sessions) {
    s.matched.sort((a, b) => b.bytes - a.bytes);
    s.domains = s.matched.flatMap((m) => m.raw);
    s.domainsBasis = s.matched.length ? "size" : "none";
    // A session of "encrypted" traffic can take the name of a site only if that site is most of it.
    s.mainSite = s.matched.find((m) => !m.ip && m.bytes >= 0.5 * s.bytes)?.site || null;
  }
}

function topDestinationsOf(groups) {
  const by = new Map();
  let total = 0;
  for (const g of groups) {
    total += g.bytes || 0;
    if (!g.rawApp || g.rawApp === "Local network" || g.category === "Local network" || /^(Unidentified|DNS|HTTPS?)$/.test(g.rawApp) || /^[\d.:]+$/.test(g.rawApp)) continue;
    by.set(g.rawApp, (by.get(g.rawApp) || 0) + (g.bytes || 0));
  }
  return [...by]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, bytes]) => ({ name, bytes, share: total ? bytes / total : 0 }));
}

function buildReport(query) {
  {
    const mac = (query.mac || "").toLowerCase();
    const category = query.category || "all";
    const rawAppId = String(query.appId || "all");
    // Two kinds of selection: a UniFi DPI application id, or "svc:<name>" for a service
    // only our own flow classification knows about (steamcontent.com, real-debrid.com).
    const svcName = rawAppId.startsWith("svc:") ? rawAppId.slice(4) : null;
    const appId = svcName ? "all" : rawAppId;
    const appSelected = rawAppId !== "all";
    const range = rangeFor(query);
    const { start, end, grain } = range;
    // db.dpiMaps(), not ensureDpi(): the latter calls unifi.listDpiCatalog() when the
    // local catalog is >12 h old, which would make a report request hit the console
    // (REVIEW rule 2/8). The catalog is refreshed by snapshot() and /api/clients, both
    // of which already talk to UniFi. A cold, empty catalog just degrades app names.
    const maps = db.dpiMaps();
    const bundle = cache.readDays(dayKeysForRange(start, end));
    const live = bundle.traffic;
    // Flows are queried from flows.db per need (UU-C-062), never loaded whole.
    const flowDays = bundle.flowDays;
    let rows = range.partial
      ? bucketTrafficRows(bundle.buckets, start, end, mac || null, maps, live)
      : flattenTraffic(live, mac || null, maps);
    // Flow queries for a stretch inside the days only see that stretch.
    const span = range.partial ? { from: start, to: end } : undefined;

    // ONE SOURCE PER SCREEN (UU-C-043). Every number on the page comes from the same
    // basis, so they add up by construction instead of by luck:
    //   "dpi"   — a UniFi application (or all apps). Header, Apps table, categories and
    //             devices from DPI day totals; the chart and sessions from 5-minute DPI
    //             buckets of the same counters. Flow records only name destinations.
    //   "flows" — a service only our classifier knows (svc:<name>). Everything from the
    //             flow records matched to it.
    // The old design picked the app from DPI and drew the chart from flows matched by
    // name. Audited over the whole cache, 384 of 461 device/app/day selections with
    // >= 20 MB drew an empty chart that way.
    const basis = svcName ? "flows" : "dpi";
    const scopedRows = filterCategory(rows, category);
    rows = filterApp(scopedRows, appId, maps);

    const step = grain === "5min" ? BUCKET_MS : grain === "hour" ? 3600000 : 86400000;
    const now = Date.now();
    // Where 5-minute detail exists. Outside these spans the day's total is known but not
    // when it happened, and the chart says so instead of drawing zero.
    // 5-minute bars count only real 5-minute detail; hours UniFi kept as one total are not
    // "detail" at that scale (UU-C-075).
    const spans = (grain === "5min" ? bundle.fineSpans : bundle.bucketSpans)
      .map(([a, b]) => [Math.max(a, start), Math.min(b, end)])
      .filter(([a, b]) => b > a)
      .sort((x, y) => x[0] - y[0]);
    const coveredMs = (a, b) =>
      spans.reduce((n, [x, y]) => n + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
    const timelineMap = new Map();
    for (let t = start; t < end; t += step) {
      const until = Math.min(t + step, now);
      timelineMap.set(t, {
        t,
        label: grain === "hour" ? `${String(zonedHour(t)).padStart(2, "0")}:00` : grain === "5min" ? zonedClock(t) : zonedDateKey(t),
        totalBytes: 0,
        down: 0,
        up: 0,
        // Share of this bar's time that has 5-minute detail, 0..1. Daily bars come from
        // day totals and flow screens from flow timestamps, so both are always whole.
        coverage:
          grain === "day" || basis === "flows" || until <= t ? 1 : Math.min(1, coveredMs(t, until) / (until - t)),
      });
    }
    const place = (t, bytes, down, up) => {
      const bucket = timelineMap.get(start + Math.floor(Math.max(0, t - start) / step) * step);
      if (!bucket) return;
      bucket.totalBytes += bytes;
      bucket.down += Number(down || 0);
      bucket.up += Number(up || 0);
    };

    const deviceNames = new Map();
    for (const item of live) {
      if (item.client?.mac) deviceNames.set(item.client.mac, item.client.name || item.client.mac);
    }
    // Local destinations UniFi only knows by MAC or IP (UU-F-052) get a name from the
    // stored client list, or from the SIEM events (aliases such as Unraid containers, and
    // the switch/AP/gateway names). Report-time only: the cache keeps the raw address.
    const localName = (() => {
      const byMac = new Map();
      const byIp = new Map();
      // UniFi gives an unnamed client its MAC as the name; that is not a name.
      const real = (n) => (n && !/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(String(n).trim()) ? n : null);
      for (const c of db.listStoredClients()) {
        const n = real(c.name) || real(c.hostname);
        if (!n) continue;
        if (c.mac) byMac.set(String(c.mac).toLowerCase(), n);
        if (c.ip) byIp.set(c.ip, n);
      }
      for (const [m, n] of db.siemNamesByMac()) if (!byMac.has(m) && real(n)) byMac.set(m, n);
      // Then UniFi's own devices (every interface) and known, also offline, clients.
      const saved = db.localNames();
      return (domain) => {
        const d = String(domain || "").toLowerCase();
        const n = byMac.get(d) || byIp.get(d) || real(saved.get(d));
        if (n) return n;
        // No name anywhere: the address itself, so each device is its own row instead of
        // one anonymous "Local network" bucket (owner: "if no name just report it as mac").
        return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(d) || /^\d{1,3}(\.\d{1,3}){3}$/.test(d) || /^[0-9a-f:]+:[0-9a-f:]*$/.test(d) ? d : null;
      };
    })();
    const named = (row) => {
      if (row.app !== "Local network") return row;
      const n = localName(row.domain);
      return n ? { ...row, app: n } : row;
    };
    // Per day x app x device byte sums, in first-seen order, with local names applied.
    const flowGroups = (span ? flowstore.groupsInRange(flowDays, mac || null, span.from, span.to) : flowstore.groups(flowDays, mac || null)).map((g) => ({
      ...g,
      app: g.app === "Local network" ? localName(g.ldomain) || g.app : g.app,
      rawApp: g.app,
    }));
    // The selection as a database filter: the stored app names, and the "Local network"
    // destinations, whose (named) app matches. null = everything.
    const selectedFilter = (() => {
      if (!svcName && (appId == null || appId === "" || appId === "all")) return null;
      const apps = new Set();
      const localDomains = new Set();
      for (const g of flowGroups) {
        if (!flowMatchesSelectedApp(g, appId, maps, svcName)) continue;
        if (g.rawApp === "Local network") localDomains.add(g.ldomain);
        else apps.add(g.rawApp);
      }
      return { apps: [...apps], localDomains: [...localDomains] };
    })();
    // Only a flow screen needs the matched rows themselves; a DPI screen only shows the
    // newest few as activity.
    const matchedFlows =
      basis === "flows"
        ? flowstore.rowsForApps(flowDays, mac || null, selectedFilter.apps, selectedFilter.localDomains, span).map(named)
        : [];

    const SESSION_GAP = 10 * 60 * 1000;
    // Listed individually above this; the rest is summarised so the list still adds up.
    const SESSION_LIST_MIN = 1024 * 1024;
    let totals;
    let chartBytes = 0;
    let rawSessions = [];
    let trickle = [];
    let apps;
    let categories;
    let clients;

    if (basis === "dpi") {
      totals = {
        bytes: rows.reduce((s, r) => s + r.totalBytes, 0),
        rx: rows.reduce((s, r) => s + r.bytesRx, 0),
        tx: rows.reduce((s, r) => s + r.bytesTx, 0),
        source: "dpi",
      };
      const bucketRows = [];
      for (const b of bundle.buckets) {
        if (b[0] < start || b[0] >= end) continue;
        if (mac && b[1] !== mac) continue;
        const id = canonicalAppId(b[2], b[3], maps);
        bucketRows.push({
          t: b[0],
          tEnd: b[0] + (b[7] || BUCKET_MS),
          mac: b[1],
          appId: id,
          catId: b[3],
          app: appName(id, b[3], maps),
          category: catName(b[3], maps),
          bytesRx: b[4],
          bytesTx: b[5],
          totalBytes: b[4] + b[5],
          bytes: b[4] + b[5],
          activitySeconds: b[6],
        });
      }
      const selBuckets = filterApp(filterCategory(bucketRows, category), appId, maps);
      if (grain === "day") {
        for (const day of bundle.perDay) {
          const dayRows = filterApp(
            filterCategory(flattenTraffic(day.traffic, mac || null, maps), category),
            appId,
            maps
          );
          const bytes = dayRows.reduce((n, r) => n + r.totalBytes, 0);
          place(Math.max(day.start, start), bytes, dayRows.reduce((n, r) => n + r.bytesRx, 0), dayRows.reduce((n, r) => n + r.bytesTx, 0));
          chartBytes += bytes;
        }
      } else {
        for (const r of selBuckets) {
          // In 5-minute bars an hourly row (an hour UniFi only kept as one total) has no place:
          // it stays in the header and is reported as not drawn, never spread into fake detail.
          if (r.tEnd - r.t > step) continue;
          place(r.t, r.bytes, r.bytesRx, r.bytesTx);
          chartBytes += r.bytes;
        }
      }
      // Background chatter (a few KB every few minutes) must not hold a session open: a
      // 40-minute App Store download read as "1h 55m" because of 80 KB of keep-alives.
      // Those buckets are left out of session boundaries but still counted, as bursts.
      const TRICKLE = 64 * 1024;
      // A lump of several hours is no session: like the chart, the list leaves it out.
      const placed = selBuckets.filter((r) => r.tEnd - r.t <= HOUR);
      trickle = placed.filter((r) => r.bytes < TRICKLE);
      rawSessions = sessionize(
        placed.filter((r) => r.bytes >= TRICKLE),
        { gapMs: SESSION_GAP, minBytes: 0, keyBy: "mac+app" }
      ).map((s) => ({
        ...s,
        activeSeconds: s.rows.reduce((n, r) => n + r.activitySeconds, 0),
        flowCount: null,
        source: "dpi",
      }));
      apps = aggregateApps(rows, maps);
      const devicesByApp = new Map();
      for (const r of rows) {
        const key = canonicalAppId(r.appId, r.catId, maps);
        const byMac = devicesByApp.get(key) || new Map();
        byMac.set(r.mac, (byMac.get(r.mac) || 0) + r.totalBytes);
        devicesByApp.set(key, byMac);
      }
      for (const a of apps) {
        const byMac = devicesByApp.get(a.appId);
        a.topDevices = byMac
          ? [...byMac.entries()]
              .sort((x, y) => y[1] - x[1])
              .slice(0, 3)
              .map(([m, b]) => ({ name: deviceNames.get(m) || m, bytes: b }))
          : [];
      }
      categories = aggregateCats(rows, maps);
      clients = aggregateClients(rows);
    } else {
      totals = {
        bytes: matchedFlows.reduce((n, r) => n + r.bytes, 0),
        rx: matchedFlows.reduce((n, r) => n + Number(r.bytesRx || 0), 0),
        tx: matchedFlows.reduce((n, r) => n + Number(r.bytesTx || 0), 0),
        source: "flows",
      };
      for (const r of matchedFlows) {
        if (!r.t) continue;
        place(r.t, r.bytes, r.bytesRx, r.bytesTx);
        chartBytes += r.bytes;
      }
      rawSessions = sessionize(matchedFlows, { gapMs: SESSION_GAP, minBytes: 0, keyBy: "mac+app" }).map((s) => ({
        ...s,
        activeSeconds: null,
        source: "flows",
        domainsBasis: "app",
      }));
      const macs = new Map();
      for (const r of matchedFlows) {
        const m = macs.get(r.mac) || {
          mac: r.mac,
          name: deviceNames.get(r.mac) || r.mac,
          totalBytes: 0,
          bytesRx: 0,
          bytesTx: 0,
        };
        m.totalBytes += r.bytes;
        m.bytesRx += Number(r.bytesRx || 0);
        m.bytesTx += Number(r.bytesTx || 0);
        macs.set(r.mac, m);
      }
      clients = [...macs.values()].sort((a, b) => b.totalBytes - a.totalBytes);
      const category0 = matchedFlows[0]?.category || "Unknown";
      apps = totals.bytes
        ? [
            {
              appId: rawAppId,
              app: svcName,
              category: category0,
              totalBytes: totals.bytes,
              bytesRx: totals.rx,
              bytesTx: totals.tx,
              activitySeconds: null,
              source: "flows",
              topDevices: clients.slice(0, 3).map((c) => ({ name: c.name, bytes: c.totalBytes })),
            },
          ]
        : [];
      categories = totals.bytes
        ? [{ catId: null, category: category0, totalBytes: totals.bytes, bytesRx: totals.rx, bytesTx: totals.tx }]
        : [];
    }
    // Connection records have their own times, so a lump of UniFi's app traffic takes no hours from them.
    const lostSpans = lostSpansFor(bundle, start, end).filter((sp) => basis !== "flows" || sp.lumpBytes == null);

    // Missing days filled from UniFi's daily per-device report (UU-C-057): a whole lost day
    // gets the device's daily total, a partly lost day only what the daily total has beyond
    // what was saved. Device totals only — no apps, no hours — so never when an app or a
    // category is selected, and never added to `totals` / `timeline`: they travel as
    // `dailyFill` and are drawn apart.
    const dailyFill = { days: [], totalBytes: 0, devices: [] };
    if (basis === "dpi" && !range.partial && !appSelected && (!category || category === "all") && lostSpans.length) {
      const keys = dayKeysForRange(start, Math.min(end, now));
      const rowsDaily = keys.length ? db.queryDailyDevice(keys[0], keys[keys.length - 1], mac || null) : [];
      const dailyBy = new Map();
      for (const r of rowsDaily) {
        const m = dailyBy.get(r.day) || new Map();
        m.set(r.mac, (r.rx || 0) + (r.tx || 0));
        dailyBy.set(r.day, m);
      }
      const savedBy = new Map();
      for (const day of bundle.perDay) {
        const m = new Map();
        for (const c of day.traffic || []) {
          if (mac && c.client.mac !== mac) continue;
          m.set(c.client.mac, c.usage.reduce((n, u) => n + (u.totalBytes || u.bytesRx + u.bytesTx), 0));
        }
        savedBy.set(day.dayKey, m);
      }
      const storedNames = new Map(db.listStoredClients().map((c) => [String(c.mac).toLowerCase(), c.name || c.hostname]));
      const perDevice = new Map();
      const lostDays = new Map();
      // A lump's bytes are in the day's total already: nothing to fill.
      for (const sp of lostSpans) if (sp.lumpBytes == null) lostDays.set(sp.dayKey, (lostDays.get(sp.dayKey) || false) || sp.whole);
      for (const [dayKey, whole] of lostDays) {
        const daily = dailyBy.get(dayKey);
        if (!daily) continue;
        const saved = savedBy.get(dayKey) || new Map();
        let bytes = 0;
        let devices = 0;
        for (const [m, b] of daily) {
          const add = whole ? b : Math.max(0, b - (saved.get(m) || 0));
          if (add <= 0) continue;
          bytes += add;
          devices += 1;
          perDevice.set(m, (perDevice.get(m) || 0) + add);
        }
        if (!bytes) continue;
        dailyFill.days.push({ dayKey, t: Math.max(dayStartOf(dayKey), start), bytes, devices, whole });
        dailyFill.totalBytes += bytes;
      }
      dailyFill.devices = [...perDevice.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 15)
        .map(([m, b]) => ({ mac: m, name: deviceNames.get(m) || storedNames.get(m) || m, bytes: b }));
      const filled = new Set(dailyFill.days.map((d) => d.dayKey));
      for (const sp of lostSpans) sp.filled = filled.has(sp.dayKey);
      if (grain === "day") {
        for (const d of dailyFill.days) {
          const b = timelineMap.get(start + Math.floor(Math.max(0, d.t - start) / step) * step);
          if (b) b.fillBytes = (b.fillBytes || 0) + d.bytes;
        }
      }
    }
    for (const b of timelineMap.values()) {
      const bEnd = b.t + step;
      const lostMs = lostSpans.reduce((n, sp) => n + Math.max(0, Math.min(bEnd, sp.to) - Math.max(b.t, sp.from)), 0);
      // Share of this bar's time that UniFi had deleted before it was saved, 0..1. Such
      // time is never "detail": it is reported as lost, not as a quiet stretch.
      b.lost = Math.min(1, lostMs / step);
      if (grain !== "day" && b.lost > 0) b.coverage = Math.max(0, Math.min(b.coverage, 1 - b.lost));
    }
    const timeline = [...timelineMap.values()];
    // What the header counts but the chart could not place in time: the part of a day
    // older than UniFi's ~24 h of 5-minute detail, from before the app was running.
    // Shown, never hidden, so chart + unplaced = header.
    const unplacedBytes = Math.max(0, totals.bytes - chartBytes);

    // Time in use (UU-C-108): every session of the selection merged on the clock, so two
    // overlapping sessions count once. Background trickle never opens a session.
    let inUseMs = 0;
    {
      let cur = null;
      for (const s of [...rawSessions].sort((a, b) => a.start - b.start)) {
        if (cur && s.start <= cur.end) cur.end = Math.max(cur.end, s.end);
        else {
          if (cur) inUseMs += cur.end - cur.start;
          cur = { start: s.start, end: s.end };
        }
      }
      if (cur) inUseMs += cur.end - cur.start;
    }
    const listed = rawSessions.filter((s) => s.bytes >= SESSION_LIST_MIN);
    const small = rawSessions.filter((s) => s.bytes < SESSION_LIST_MIN);
    const sessionCount = listed.length;
    // Destinations only for the sessions actually listed, read per device in one pass (UU-C-208).
    const kept = capSessions(listed);
    const dpiKept = kept.filter((s) => s.source === "dpi");
    const dests = flowstore.sessionDestinations(flowDays, dpiKept.map((s) => ({ mac: s.mac, from: s.start - BUCKET_MS, to: s.end })), (ms) => zonedDateKey(ms));
    const destOf = new Map(dpiKept.map((s, i) => [s, dests[i]]));
    matchDestinations(dpiKept, (s) => destOf.get(s));
    const sessions = kept.map((s) => ({
      app: s.app,
      category: s.category,
      mac: s.mac,
      device: deviceNames.get(s.mac) || s.mac || "unknown",
      start: s.start,
      end: s.end,
      at: formatClock(s.start, tz),
      endAt: formatClock(s.end, tz),
      durationMs: s.durationMs,
      activeSeconds: s.activeSeconds,
      bytes: s.bytes,
      down: s.bytesRx,
      up: s.bytesTx,
      flowCount: s.flowCount,
      domains: s.domains,
      matchedBytes: s.matchedBytes,
      // Site names, each once (UU-C-178): UniFi writes "<ip>_<name>", one entry per address.
      sites: sessionSites(s.domains),
      // An "encrypted" or unidentified session is named after where it went: "real-debrid.com".
      site: !PLUMBING_SESSION.test(s.app || "") ? null : s.source === "dpi" ? s.mainSite : sessionSites(s.domains)[0]?.name || null,
      domainsBasis: s.domainsBasis,
      source: s.source,
    }));
    const listedBytes = listed.reduce((n, s) => n + s.bytes, 0);
    const shownBytes = sessions.reduce((n, s) => n + s.bytes, 0);
    const sessionsOmitted = {
      count: small.length + (listed.length - sessions.length) + trickle.length,
      bytes:
        small.reduce((n, s) => n + s.bytes, 0) + (listedBytes - shownBytes) + trickle.reduce((n, r) => n + r.bytes, 0),
      ...(() => {
        const shown = new Set(kept);
        const rest = [...listed.filter((s) => !shown.has(s)), ...small];
        return {
          down: rest.reduce((n, s) => n + Number(s.bytesRx || 0), 0) + trickle.reduce((n, r) => n + Number(r.bytesRx || 0), 0),
          up: rest.reduce((n, s) => n + Number(s.bytesTx || 0), 0) + trickle.reduce((n, r) => n + Number(r.bytesTx || 0), 0),
        };
      })(),
    };

    const activity = flowstore
      .latest(flowDays, mac || null, selectedFilter, 80, span)
      .map(named)
      .map((row) => ({
        t: row.t,
        at: formatClock(row.t, tz),
        app: row.app,
        category: row.category,
        domain: row.domain,
        service: row.service,
        action: row.action,
        bytes: row.bytes,
        kind: row.kind,
      }));

    // Traffic that never left the network. UniFi's DPI counters cover internet traffic
    // only — a TV streaming from a home media server showed 9.8 GB of DPI against 133 GB — so
    // this comes from flow records and is reported on its own. It is deliberately NOT
    // added to `totals`, `apps`, `categories` or `clients`: those stay exactly UniFi's
    // numbers, and mixing the two sources is what UU-C-043 removed (UU-F-051).
    const localByApp = new Map();
    let localBytes = 0;
    let localDown = 0;
    let localUp = 0;
    for (const row of flowGroups) {
      if (row.category !== "Local network") continue;
      localBytes += row.bytes;
      localDown += row.down || 0;
      localUp += row.up || 0;
      const cur = localByApp.get(row.app) || { app: row.app, bytes: 0, down: 0, up: 0, byMac: new Map() };
      cur.bytes += row.bytes;
      cur.down += row.down || 0;
      cur.up += row.up || 0;
      cur.byMac.set(row.mac, (cur.byMac.get(row.mac) || 0) + row.bytes);
      localByApp.set(row.app, cur);
    }
    // Internet traffic UniFi's counters missed (UU-C-206). A container with its own address that
    // only talks through a VPN tunnel read 0 B all day while its connection records showed PIA's
    // API, the tunnel and DNS. Only for one device with nothing counted at all, and reported
    // apart like local traffic: totals stay UniFi's. Connection records undercount long
    // connections (a tunnel is one record), so this is a floor, not a measurement.
    let uncounted = null;
    if (mac && basis === "dpi" && !appSelected && (!category || category === "all") && totals.bytes === 0) {
      const byApp = new Map();
      let bytes = 0;
      let down = 0;
      let up = 0;
      for (const row of flowGroups) {
        if (row.category === "Local network") continue;
        bytes += row.bytes || 0;
        down += row.down || 0;
        up += row.up || 0;
        byApp.set(row.app, (byApp.get(row.app) || 0) + (row.bytes || 0));
      }
      if (bytes > 0) {
        const apps = [...byApp.entries()].sort((a, b) => b[1] - a[1]).map(([app]) => app);
        uncounted = { bytes, down, up, apps: apps.slice(0, 4), more: Math.max(0, apps.length - 4) };
      }
    }
    const localServices = [...localByApp.values()]
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 12)
      .map((l) => {
        const top = [...l.byMac.entries()].sort((a, b) => b[1] - a[1])[0];
        return {
          app: l.app,
          value: `svc:${l.app}`,
          bytes: l.bytes,
          down: l.down,
          up: l.up,
          topDevice: top ? deviceNames.get(top[0]) || top[0] : null,
          deviceCount: l.byMac.size,
        };
      });

    // One device's unnamed traffic by who owns the addresses (UU-C-287): "Unidentified" in
    // UniFi's counters, placed by the connection records. Shares of the unnamed bytes; only
    // an owner with most of them is named on the page (REVIEW rule 24).
    let unnamedTo = null;
    if (mac) {
      const own = flowstore.unnamedOwners(flowDays, mac, span);
      const total = own.reduce((n, o) => n + o.bytes, 0);
      if (total > 0) unnamedTo = { bytes: total, owners: own.map((o) => ({ owner: o.owner, bytes: o.bytes, connections: o.n, share: Math.round((o.bytes / total) * 100) })) };
    }

    // UniFi's SIEM events (UU-C-050), read from SQLite — never from syslog-ng or UniFi on
    // the request path. Events about a device, plus ad-block hits; no traffic volume.
    const logCount = db.countSiem("log", start, end, mac || null);
    // The pulled System Log ("log") is the primary source. Syslog CEF events describe the
    // same things, so they are only used for a range the System Log has nothing for.
    const eventKind = logCount ? "log" : "cef";
    const siemEvents = db
      .siemOfKind(eventKind, start, end, mac || null, 200)
      .map((e) => {
        const d = e.data || {};
        return {
          ts: e.ts,
          at: formatClock(e.ts, tz),
          name: e.name,
          category: e.category,
          severity: d.severity ?? null,
          mac: e.mac,
          device: d.clientAlias || deviceNames.get(e.mac) || d.clientHostname || e.mac || null,
          via:
            d.via ||
            (d.lastConnectedToDeviceName
              ? `${d.lastConnectedToDeviceName}${d.lastConnectedToDevicePort ? ` port ${d.lastConnectedToDevicePort}` : ""}`
              : d.apName || d.deviceName || null),
          duration: d.duration || null,
          usageDown: d.usageDown || null,
          usageUp: d.usageUp || null,
          msg: d.msg || null,
        };
      });
    const adRows = db.siemOfKind("dns", start, end, mac || null);
    const countBy = (rows, key) => {
      const m = new Map();
      for (const r of rows) {
        const k = key(r);
        if (k) m.set(k, (m.get(k) || 0) + 1);
      }
      return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count }));
    };
    const siemSummary = {
      configured: true,
      events: siemEvents,
      eventCount: logCount || db.countSiem(eventKind, start, end, mac || null),
      adBlocks: {
        count: adRows.length,
        topDomains: countBy(adRows, (r) => r.data?.domain),
        topDevices: mac ? [] : countBy(adRows, (r) => deviceNames.get(r.mac) || r.mac),
      },
    };

    // App picker: UniFi's applications, plus services only our classifier names. A
    // detected service that is really a DPI app's own CDN (crunchyrollcdn.com) is hidden
    // behind that app rather than listed twice — but its bytes are NOT added to the DPI
    // figure any more; that mixing is what put 4.69 GB beside a 131.8 MB app.
    const choiceByKey = new Map();
    const normName = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    for (const a of aggregateApps(scopedRows, maps)) {
      choiceByKey.set(normName(a.app), { value: String(a.appId), app: a.app, category: a.category, totalBytes: a.totalBytes, down: a.bytesRx, up: a.bytesTx, source: "unifi" });
    }
    const detected = new Map();
    for (const row of flowGroups) {
      if (!row.app || row.app === "Unidentified" || row.app === "DNS" || row.app === "Local network") continue; // "Local network" is the unnamed bucket; named LAN hosts pass
      detected.set(row.app, (detected.get(row.app) || 0) + Number(row.bytes || 0));
    }
    for (const [name, bytes] of detected) {
      const key = normName(name);
      if (choiceByKey.has(key)) continue;
      if (localByApp.has(name)) {
        // A LAN service cannot be a DPI app, so it is never folded into one.
        choiceByKey.set(key, { value: `svc:${name}`, app: name, totalBytes: bytes, source: "local" });
        continue;
      }
      if ([...choiceByKey.values()].some((c) => c.source === "unifi" && domainFoldsIntoApp(name, c.app))) continue;
      choiceByKey.set(key, {
        value: `svc:${name}`,
        app: name,
        totalBytes: bytes,
        source: "detected",
        infrastructure: isInfrastructureDomain(name),
      });
    }
    const APP_CHOICE_MIN_BYTES = 1024 * 1024;
    const APP_CHOICE_LIMIT = 60;
    const appChoices = [...choiceByKey.values()]
      .filter((a) => a.totalBytes >= APP_CHOICE_MIN_BYTES)
      .sort((a, b) => b.totalBytes - a.totalBytes)
      .slice(0, APP_CHOICE_LIMIT);

    return {
      start,
      end,
      grain,
      // A stretch inside a day: everything on it comes from its 5-minute rows (UU-C-075).
      partial: Boolean(range.partial),
      tz,
      appId: appSelected ? rawAppId : null,
      basis,
      source: bundle.fetchedAt ? "cache" : "empty",
      cachedAt: bundle.fetchedAt || null,
      missingDays: bundle.missingDays,
      totals,
      // Flow-derived and reported apart from `totals`, which stays UniFi's own count.
      localBytes: basis === "flows" ? 0 : localBytes,
      localDown: basis === "flows" ? 0 : localDown,
      localUp: basis === "flows" ? 0 : localUp,
      localServices: basis === "flows" ? [] : localServices,
      uncounted,
      unnamedTo,
      unplacedBytes,
      lostSpans,
      dailyFill,
      siem: siemSummary,
      // Share of the range with 5-minute detail, 0..1.
      detailCoverage:
        grain === "day" || basis === "flows"
          ? 1
          : Math.max(
              0,
              coveredMs(start, Math.min(end, now)) -
                lostSpans.reduce((n, sp) => n + Math.max(0, Math.min(sp.to, end, now) - Math.max(sp.from, start)), 0)
            ) / Math.max(1, Math.min(end, now) - start),
      timeline,
      activity,
      sessions,
      sessionCount,
      sessionsOmitted,
      // Where the traffic in scope went, from the connection records (UU-C-178): explains an
      // "SSL/TLS" row ("mostly real-debrid.com").
      topDestinations: topDestinationsOf(flowGroups),
      time: { inUseMs, sessions: rawSessions.length },
      apps,
      appChoices,
      categories,
      clients,
    };
  }
}

app.get("/api/report", (req, res) => {
  try {
    res.json(buildReport(req.query));
  } catch (err) {
    sendError(res, "GET /api/report", err);
  }
});

// ---- sites (UU-C-135) --------------------------------------------------------------------------
// Every site each device connected to, from the connection records NetLens stores (30 days).
// Not a DNS log: UniFi's API has none. A name is what UniFi saw in the DNS answer or the TLS
// handshake; with secure DNS it sees neither and keeps a bare IP, which the watch list names
// where it can (watchlist.js). Reads flows.db only — never UniFi — like buildReport.
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const PLUMBING_APP = /^(HTTPS?|SSL\/TLS|DTLS|QUIC|DNS|Unidentified)$|\b(CDN|Akamai|CloudFront|Cloudflare|Fastly|Static Content|User Content|APIs?)\b/i;
const SITES_CAP = 2000;

const ownerOf = (ip) => asnOwnerForIp(ip) || "Unidentified";

// What an unnamed address is called (UU-C-366, 367): the network, or the server's own name.
// `maybe`: watched sites that use the address too, for the row's details.
function addressLabel(s) {
  if (!IPV4_RE.test(s.site)) return {};
  const more = addresses.known(s.site) || {};
  const d = describe({ owner: asnOwnerForIp(s.site), ptr: more.ptr, block: more.block, domainOf: registrableDomain });
  return {
    ...(d ? { label: d.name, shared: d.shared, labelBy: d.by } : {}),
    ...(more.ptr ? { ptr: more.ptr } : {}),
    ...(more.block || more.org ? { registered: [more.org, more.block].filter(Boolean).join(" · ") } : {}),
    ...(s.maybe.size ? { maybe: [...s.maybe].sort() } : {}),
  };
}

function siteIndex(query) {
  const mac = String(query.mac || "").toLowerCase() || null;
  const range = rangeFor(query);
  const have = flowstore.dayInfo();
  const days = dayKeysForRange(range.start, range.end).filter((d) => have.has(d));
  const span = range.partial ? { from: range.start, to: range.end } : undefined;
  const match = watchlist.matcher();
  const group = query.group === "domain";
  const sites = new Map();
  const perMac = new Map(); // connections per device
  // Rows come ordered by destination: what its name says is worked out once per name (UU-C-346).
  let dom = null;
  let bare = false;
  let watched = null;
  let common = null;
  let split = null;
  for (const r of flowstore.siteSummary(days, mac, span)) {
    perMac.set(r.mac, (perMac.get(r.mac) || 0) + r.n);
    const d = String(r.domain || "");
    if (d !== dom) {
      dom = d;
      bare = IPV4_RE.test(d);
      const isName = Boolean(d) && d !== "unknown" && !bare;
      watched = isName ? watchlist.categoryForHost(d) : null;
      split = watched ? splitHost(d) : null;
      common = isName && !watched ? siteCategory(d) : null;
    }
    let ip = bare ? dom : r.ip || null;
    let named = Boolean(dom) && dom !== "unknown" && !bare;
    let maybe = null;
    let site = named ? dom : ip || "";
    let app = r.app || "Unidentified";
    let category = r.category || "Unknown";
    let how = null;
    // A watched site's name on an address many sites share proves nothing about this device: the
    // row goes by its address, and only its details mention the site (UU-C-366).
    const j = watched ? watchlist.judge({ host: split.name, ip: split.ip || r.ip, borrowed: !split.ip && Boolean(r.ip), first: r.first || 0 }) : null;
    if (j?.unnamed) {
      maybe = j.maybe;
      ip = split.ip || r.ip;
      named = false;
      site = ip;
      app = ownerOf(ip);
      category = "Web services";
    } else if (j) category = j.category;
    // No rule knew the site: a common-site category beats "Web services" (sitecats.js).
    else if (named && category === "Web services") category = common || category;
    else if (!named && ip) {
      const m = match(ip, r.last || range.end);
      if (m?.maybe) maybe = m.maybe;
      else if (m) {
        how = { match: m.match, confidence: m.confidence };
        category = m.category;
        site = app = m.site;
      }
    }
    if (!site) site = "No name";
    const key = `${group && site !== "No name" ? registrableDomain(site) || site : site}\u0000${category}`;
    let s = sites.get(key);
    if (!s) {
      s = { key, site: key.split("\u0000")[0], category, apps: new Map(), n: 0, bytes: 0, down: 0, up: 0, first: null, last: 0, macs: new Map(), ip: null, how: null, raw: new Set(), maybe: new Set() };
      sites.set(key, s);
    }
    s.apps.set(app, (s.apps.get(app) || 0) + r.bytes + r.n);
    s.n += r.n;
    s.bytes += r.bytes;
    s.down += r.down || 0;
    s.up += r.up || 0;
    if (r.first && (!s.first || r.first < s.first)) s.first = r.first;
    if (r.last > s.last) s.last = r.last;
    s.macs.set(r.mac, (s.macs.get(r.mac) || 0) + r.n);
    if (!s.ip && ip && !named) s.ip = ip;
    if (how && (!s.how || s.how.confidence === "possible")) s.how = how;
    s.raw.add(r.domain ?? null);
    for (const name of maybe || []) s.maybe.add(name);
  }
  return { range, days, span, mac, sites, perMac };
}

function buildSites(query) {
  const { range, days, span, mac, sites, perMac } = siteIndex(query);
  const nameOf = insights.names();
  const showBg = query.bg === "1";
  const q = String(query.q || "").trim().toLowerCase();
  const cats = new Set(String(query.cat || "").split(",").filter(Boolean));
  const all = { sites: sites.size, n: 0, bytes: 0 };
  const list = [];
  const hidden = { sites: 0, n: 0 };
  for (const s of sites.values()) {
    all.n += s.n;
    all.bytes += s.bytes;
    const app = [...s.apps].sort((a, b) => b[1] - a[1])[0][0];
    const watched = watchlist.watchedCategories.includes(s.category) || s.category === "Local network";
    const plumbing = !watched && !/^Calls\b/.test(app) && (/^(Network protocols|Unknown)$/.test(s.category) || PLUMBING_APP.test(app));
    const row = {
      key: s.key,
      site: s.site,
      app,
      category: s.category,
      n: s.n,
      bytes: s.bytes,
      down: s.down,
      up: s.up,
      first: s.first,
      last: s.last,
      devices: s.macs.size,
      top: [...s.macs].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([m]) => ({ mac: m, name: nameOf(m) })),
      ip: s.ip,
      match: s.how?.match || null,
      confidence: s.how?.confidence || null,
      plumbing,
      ...addressLabel(s),
    };
    if (plumbing && !showBg) {
      hidden.sites += 1;
      hidden.n += s.n;
      continue;
    }
    if (q && ![row.site, row.app, row.ip, row.label].some((v) => String(v || "").toLowerCase().includes(q))) continue;
    list.push(row);
  }
  // Chip counts: everything the search and the background toggle leave, before the chips.
  const byCat = new Map();
  for (const r of list) {
    const c = byCat.get(r.category) || { category: r.category, sites: 0, n: 0, bytes: 0 };
    c.sites += 1;
    c.n += r.n;
    c.bytes += r.bytes;
    byCat.set(r.category, c);
  }
  const shown = cats.size ? list.filter((r) => cats.has(r.category)) : list;
  const total = shown.reduce((t, r) => ({ sites: t.sites + 1, n: t.n + r.n, bytes: t.bytes + r.bytes }), { sites: 0, n: 0, bytes: 0 });
  const sortBy = { bytes: (a, b) => b.bytes - a.bytes, last: (a, b) => b.last - a.last }[query.sort] || ((a, b) => b.n - a.n || b.bytes - a.bytes);
  shown.sort(sortBy);
  return {
    start: range.start,
    end: range.end,
    days: days.length,
    mac,
    group: query.group === "domain" ? "domain" : "site",
    devices: (mac ? flowstore.siteDevices(days, span) : [...perMac].map(([m, n]) => ({ mac: m, n })).sort((a, b) => b.n - a.n || (a.mac < b.mac ? -1 : 1))).map((d) => ({ mac: d.mac, name: nameOf(d.mac), n: d.n })),
    categories: [...byCat.values()].sort((a, b) => b.sites - a.sites),
    all,
    hidden,
    total,
    truncated: shown.length > SITES_CAP,
    sites: shown.slice(0, SITES_CAP),
    watch: { refreshedAt: Number(db.metaGet("watch_refreshed_at")) || null, categories: watchlist.watchedCategories },
  };
}

app.get("/api/sites", (req, res) => {
  try {
    res.json(buildSites(req.query));
  } catch (err) {
    sendError(res, "GET /api/sites", err);
  }
});

// The newest connections behind one row of the Sites page.
app.get("/api/sites/hits", (req, res) => {
  try {
    const { days, span, mac, sites } = siteIndex(req.query);
    const s = sites.get(String(req.query.key || ""));
    const nameOf = insights.names();
    const rows = s ? flowstore.siteHits(days, mac, [...s.raw].filter((d) => d != null), 50, span) : [];
    res.json({
      hits: rows.map((r) => ({ t: r.t, tEnd: r.tEnd, mac: r.mac, device: nameOf(r.mac), bytes: r.bytes || 0, down: r.bytesRx || 0, up: r.bytesTx || 0, domain: s.maybe.size && IPV4_RE.test(s.site) ? s.site : r.domain, ip: r.ip || null })),
    });
  } catch (err) {
    sendError(res, "GET /api/sites/hits", err);
  }
});

// ---- devices (UU-C-118) ----------------------------------------------------------------------
// Every client UniFi knows, with its vendor (OUI; blank for private addresses), when UniFi
// first and last saw it, and where it last connected — switch and port, or access point and
// band. Read live from the console when the Devices page opens; renaming writes to UniFi.
const isPrivateMac = (mac) => (parseInt(String(mac).slice(0, 2), 16) & 2) === 2;
const RADIO = { ng: "2.4 GHz", na: "5 GHz", "6e": "6 GHz" };

// UniFi unreachable (or NETLENS_OFFLINE): the same list from what NetLens has stored —
// names, last samples, the saved maker and first-seen time (UU-C-129).
function storedDevices(now) {
  const nameOf = insights.names();
  const last = db.latestClientSamples();
  const first = db.firstClientSamples();
  const seen = db.presenceNow();
  return db
    .listStoredClients()
    .filter((c) => c.mac)
    .map((c) => {
      const mac = String(c.mac).toLowerCase();
      const s = last.get(mac);
      const firstSeen = c.firstSeen || first.get(mac) || null;
      return {
        mac,
        name: c.name && c.name.toLowerCase() !== mac ? c.name : null,
        hostname: c.hostname || null,
        label: nameOf(mac),
        vendor: c.vendor || makerOf(mac),
        privateMac: isPrivateMac(mac),
        firstSeen,
        lastSeen: s?.ts || null,
        isNew: Boolean(firstSeen && now - firstSeen < 7 * 86400e3),
        online: Boolean(s && now - s.ts < within(15 * 60e3, now)),
        ip: s?.ip || c.ip || null,
        wired: s ? Boolean(s.wired) : c.type === "WIRED",
        via: s?.ap_mac ? nameOf(s.ap_mac) : null,
        port: s?.wired ? s.port ?? null : null,
        band: s && !s.wired ? RADIO[s.radio] || null : null,
        network: s?.essid || null,
        blocked: Boolean(c.blocked),
        presence: seen.get(mac) || null,
        fp: (() => {
          try {
            return c.fp ? JSON.parse(c.fp) : null;
          } catch {
            return null;
          }
        })(),
      };
    })
    .sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0));
}

// What the Devices page shows beside each device (UU-C-293), from data NetLens already has —
// never another UniFi call:
//   type  — fingerprint.typeOf: the owner's choice, a VM / container, UniFi's fingerprint, a guess;
//   today — today's data and top apps from the same DPI day totals as Apps and the device page
//           (REVIEW rule: one source per screen), so the numbers agree;
//   now   — signal or link speed from its newest 5-minute sample (wired: the port's, UU-C-291);
//   host  — the device a VM / container runs on, as the Network map groups it (UU-C-165).
function enrichDevices(devices, now) {
  const maps = db.dpiMaps();
  const bundle = cache.readDays([zonedDateKey(now)]);
  const today = new Map();
  for (const r of flattenTraffic(bundle.traffic, null, maps)) {
    const d = today.get(r.mac) || { bytes: 0, down: 0, up: 0, apps: new Map() };
    d.bytes += r.totalBytes;
    d.down += Number(r.bytesRx || 0);
    d.up += Number(r.bytesTx || 0);
    const name = appName(r.appId, r.catId, maps);
    const a = d.apps.get(name) || { app: name, category: catName(r.catId, maps), bytes: 0, seconds: 0 };
    a.bytes += r.totalBytes;
    a.seconds += Number(r.activitySeconds || 0);
    d.apps.set(name, a);
    today.set(r.mac, d);
  }
  const last = db.latestClientSamples();
  const hostOf = new Map();
  try {
    const map = views.networkMap({ bundle, now });
    for (const h of [map.gateway, ...map.nodes].filter(Boolean).flatMap((n) => n.clients).concat(map.loose)) {
      for (const g of h.guests || []) hostOf.set(g.mac, { mac: h.mac, name: h.name, how: g.how });
    }
  } catch (err) {
    logError("devices: host grouping", err);
  }
  const choices = fingerprint.overrides();
  // UniFi's traffic-based guesses from the gateway's log (UU-C-311), the newest per device.
  const guessed = db.latestGuesses(now - 30 * 86400e3);
  const hostMacs = new Set([...hostOf.values()].map((h) => h.mac));
  for (const d of devices) {
    const guest = guests.guestKind(d.mac, d.vendor, d.wired);
    d.type = fingerprint.typeOf(d.mac, d.fp, guest, [d.name, d.hostname], choices, { hosts: hostMacs.has(d.mac), vendor: d.vendor });
    delete d.fp;
    const g = guessed.get(d.mac);
    if (g && d.type) d.type.guesses = { ts: g.ts, below: Boolean(g.below), list: g.guesses || [] };
    const t = today.get(d.mac);
    d.today = t ? { bytes: t.bytes, down: t.down, up: t.up, apps: [...t.apps.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 4) } : null;
    const s = last.get(d.mac);
    d.now = s && now - s.ts < within(15 * 60e3, now) ? { ts: s.ts, wired: Boolean(s.wired), signal: s.wired ? null : s.signal ?? null, band: s.wired ? null : RADIO[s.radio] || null, rate: s.tx_rate ?? null } : null;
    d.host = hostOf.get(d.mac) || null;
  }
  return devices;
}

app.get("/api/devices", async (_req, res) => {
  try {
    const now = Date.now();
    if (process.env.NETLENS_OFFLINE === "1") return res.json({ devices: enrichDevices(storedDevices(now), now), ts: now, source: "offline", checks: { ...presence.state } });
    let known, online;
    try {
      // The fingerprint names are read weekly; the page never waits more than 4 s for them.
      [known, online] = await Promise.all([unifi.getKnownClients(), unifi.listConnectedClients().catch(() => []), Promise.race([fingerprint.ensureTable(now), new Promise((r) => setTimeout(r, 4000))])]);
    } catch (err) {
      logError("devices: UniFi unreachable, using stored list", err);
      return res.json({ devices: enrichDevices(storedDevices(now), now), ts: now, source: "stored", checks: { ...presence.state } });
    }
    const onlineMacs = new Set(online.map((c) => c.mac));
    const nameOf = insights.names();
    const seen = db.presenceNow();
    const devices = known
      .filter((u) => u.mac)
      .map((u) => {
        const mac = String(u.mac).toLowerCase();
        const firstSeen = u.first_seen ? u.first_seen * 1000 : null;
        return {
          mac,
          name: u.name || null,
          hostname: u.hostname || null,
          label: u.name || u.hostname || nameOf(mac),
          vendor: u.oui || makerOf(mac),
          privateMac: isPrivateMac(mac),
          firstSeen,
          lastSeen: u.last_seen ? u.last_seen * 1000 : null,
          isNew: Boolean(firstSeen && now - firstSeen < 7 * 86400e3),
          online: onlineMacs.has(mac),
          ip: u.last_ip || u.fixed_ip || null,
          wired: Boolean(u.is_wired),
          via: u.last_uplink_name || null,
          port: u.is_wired && u.last_uplink_remote_port != null ? Number(u.last_uplink_remote_port) : null,
          band: u.is_wired ? null : RADIO[u.last_radio] || null,
          network: u.last_connection_network_name || null,
          blocked: Boolean(u.blocked),
          // Background presence (UU-C-124): online in UniFi, answering on the LAN, or off.
          presence: seen.get(mac) || null,
          fp: fingerprint.namesOf(u),
        };
      })
      .sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0));
    try {
      db.saveClientDetails(devices);
    } catch (err) {
      logError("devices: save details", err);
    }
    res.json({ devices: enrichDevices(devices, now), ts: now, source: "unifi", checks: { ...presence.state } });
  } catch (err) {
    sendError(res, "GET /api/devices", err);
  }
});

app.post("/api/devices/:mac/name", async (req, res) => {
  try {
    const mac = String(req.params.mac || "").toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return res.status(400).json({ error: "That is not a MAC address." });
    const name = String(req.body?.name ?? "").trim().slice(0, 64);
    await unifi.setClientName(mac, name);
    db.setStoredClientName(mac, name);
    health.refreshLocalNames({ force: true }).catch(() => {});
    res.json({ ok: true, mac, name });
  } catch (err) {
    sendError(res, "POST /api/devices/:mac/name", err);
  }
});

// A device's online / on-network / off changes, newest last (UU-C-124).
// A Wi-Fi device's connects, roams and disconnects (UU-C-286), newest first, with where it spent
// its time. ?days=1-30, default 7.
app.get("/api/devices/:mac/wifi-history", (req, res) => {
  try {
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
    const now = Date.now();
    const h = insights.wifiHistory(req.params.mac, now - days * 86400e3, now + 1);
    // Why it left, from the access point's own log (UU-C-299), on each disconnect it matches.
    const why = wifiproblems.leavesNear(req.params.mac, now - days * 86400e3, now + 1);
    for (const e of h.events || []) if (e.kind === "disconnect") e.why = why(e.ts);
    res.json({ days, ...h });
  } catch (err) {
    sendError(res, "GET /api/devices/:mac/wifi-history", err);
  }
});

// Wi-Fi problems from the access points' logs (UU-C-299): leaves with their reason, DNS
// timeouts, anomalies. `date=` one day, else the last `days` (1-30, default 7).
app.get("/api/devices/:mac/wifi-problems", (req, res) => {
  try {
    const mac = String(req.params.mac || "").toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return res.status(400).json({ error: "That is not a MAC address." });
    const now = Date.now();
    const date = /^\d{4}-\d\d-\d\d$/.test(String(req.query.date || "")) ? String(req.query.date) : null;
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
    const start = date ? zonedMidnight(date) : now - days * 86400e3;
    const end = date ? zonedMidnight(addDays(date, 1)) : now + 1;
    res.json({ mac, date, days: date ? 1 : days, start, end, ...wifiproblems.forDevice(mac, start, end) });
  } catch (err) {
    sendError(res, "GET /api/devices/:mac/wifi-problems", err);
  }
});

// A wired device's link drops from the switches' own log (UU-C-311): per port it used, each time
// the link went down and the speed it came back at. `date=` one day, else the last `days` (1-30, default 7).
app.get("/api/devices/:mac/cable", (req, res) => {
  try {
    const mac = String(req.params.mac || "").toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return res.status(400).json({ error: "That is not a MAC address." });
    const now = Date.now();
    const date = /^\d{4}-\d\d-\d\d$/.test(String(req.query.date || "")) ? String(req.query.date) : null;
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
    const start = date ? zonedMidnight(date) : now - days * 86400e3;
    const end = date ? zonedMidnight(addDays(date, 1)) : now + 1;
    res.json({ mac, date, days: date ? 1 : days, start, end, ...cablelinks.forDevice(mac, start, end) });
  } catch (err) {
    sendError(res, "GET /api/devices/:mac/cable", err);
  }
});

// How full a wired device's cable was (UU-C-403), from the port counters NetLens reads with every
// update. `date=` one day with every reading, else the last `days` days (1-30), one line per day.
app.get("/api/devices/:mac/load", (req, res) => {
  try {
    const mac = String(req.params.mac || "").toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return res.status(400).json({ error: "That is not a MAC address." });
    const now = Date.now();
    const one = /^\d{4}-\d\d-\d\d$/.test(String(req.query.date || ""));
    const last = one ? String(req.query.date) : zonedDateKey(now);
    const n = one ? 1 : Math.min(30, Math.max(1, Number(req.query.days) || 7));
    const keys = Array.from({ length: n }, (_, i) => addDays(last, i - n + 1));
    const start = zonedMidnight(keys[0]);
    const points = insights.cableLoad(mac, start, Math.min(now, zonedMidnight(addDays(last, 1))));
    const stretches = insights.fullStretches(points);
    const days = keys.map((date) => {
      const a = zonedMidnight(date);
      const b = zonedMidnight(addDays(date, 1));
      const own = points.filter((p) => p.at > a && p.at <= b);
      return {
        date,
        readings: own.length,
        peak: own.reduce((m, p) => (!m || p.share > m.share ? p : m), null),
        fullMs: stretches.reduce((sum, s) => sum + Math.max(0, Math.min(b, s.to) - Math.max(a, s.from)), 0),
      };
    });
    res.json({ mac, start, limit: insights.NEARLY_FULL, days, stretches, ...(one ? { points } : {}) });
  } catch (err) {
    sendError(res, "GET /api/devices/:mac/load", err);
  }
});

// Where a wired device was plugged in (UU-C-248): each switch or gateway port, from and to,
// newest first, from NetLens's samples (90 days).
app.get("/api/devices/:mac/places", (req, res) => {
  try {
    const mac = String(req.params.mac || "").toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return res.status(400).json({ error: "That is not a MAC address." });
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
    const now = Date.now();
    res.json({ mac, days, places: insights.wiredPlaces(mac, now - days * 86400e3, now + 1) });
  } catch (err) {
    sendError(res, "GET /api/devices/:mac/places", err);
  }
});

app.get("/api/devices/:mac/presence", (req, res) => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    const mac = String(req.params.mac || "").toLowerCase();
    const current = db.presenceNow().get(mac) || null;
    const since = Date.now() - days * 86400e3;
    const log = db.presenceLog(mac, since);
    // ?usual=1: how often it was here per weekday and hour, over up to 90 days.
    const back = Date.now() - 90 * 86400e3;
    const usual = req.query.usual ? usualHours(db.presenceLog(mac, back), db.pollTimes(back), tz, current) : undefined;
    res.json({ mac, days, now: current, log, usual });
  } catch (err) {
    sendError(res, "GET /api/devices/:mac/presence", err);
  }
});

// Which device a VM / container runs on (UU-C-165): what NetLens detects, and the owner's choice.
app.get("/api/devices/:mac/host", (req, res) => {
  try {
    const mac = String(req.params.mac || "").toLowerCase();
    const now = Date.now();
    const map = views.networkMap({ bundle: cache.readDays([zonedDateKey(now)]), now });
    const hosts = [map.gateway, ...map.nodes].filter(Boolean).flatMap((n) => n.clients).concat(map.loose);
    const host = hosts.find((h) => (h.guests || []).some((g) => g.mac === mac)) || null;
    const self = hosts.find((h) => h.mac === mac) || host?.guests.find((g) => g.mac === mac) || null;
    const vendor = db.listStoredClients().find((c) => String(c.mac).toLowerCase() === mac)?.vendor || null;
    res.json({
      mac,
      guest: guests.guestKind(mac, vendor, self ? self.wired : true),
      choice: guests.overrides()[mac] ?? null,
      host: host ? { mac: host.mac, name: host.name, how: host.guests.find((g) => g.mac === mac)?.how, note: host.guests.find((g) => g.mac === mac)?.note || null } : null,
      guests: (self?.guests || []).map((g) => ({ mac: g.mac, name: g.name, kind: g.kind, how: g.how })),
      grouping: guests.groupingOn(),
    });
  } catch (err) {
    sendError(res, "GET /api/devices/:mac/host", err);
  }
});

// { host: "<mac>" | "none" | null } — null returns to automatic detection.
app.post("/api/devices/:mac/host", (req, res) => {
  try {
    const choice = guests.setOverride(req.params.mac, req.body?.host ?? null);
    res.json({ ok: true, choice });
  } catch (err) {
    sendError(res, "POST /api/devices/:mac/host", err);
  }
});

// The owner's own type for a device (UU-C-293): { kind } from fingerprint.KINDS, or null for automatic.
app.post("/api/devices/:mac/kind", (req, res) => {
  try {
    const mac = String(req.params.mac || "").toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return res.status(400).json({ error: "That is not a MAC address." });
    res.json({ ok: true, kind: fingerprint.setOverride(mac, req.body?.kind || null) });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    sendError(res, "POST /api/devices/:mac/kind", err);
  }
});

// Network check for one device (UU-C-122): its last address from UniFi, LAN only.
app.post("/api/devices/:mac/probe", async (req, res) => {
  try {
    const mac = String(req.params.mac || "").toLowerCase();
    const user = (await unifi.getKnownClients()).find((u) => String(u.mac || "").toLowerCase() === mac);
    const ip = user?.last_ip || user?.fixed_ip || db.listStoredClients().find((c) => String(c.mac).toLowerCase() === mac)?.ip || null;
    if (!ip) return res.status(404).json({ error: "No known address for this device." });
    if (!probe.isPrivateIp(ip)) return res.status(400).json({ error: "Only addresses on your own network are checked." });
    const online = await unifi.listConnectedClients().catch(() => []);
    const ipOwner = new Map(online.filter((c) => c.ip).map((c) => [c.ip, c.mac]));
    const r = await probe.probeDevice(ip, mac, { ipOwner });
    const checkedAt = Date.now();
    if (!online.some((c) => c.mac === mac)) db.savePresence(mac, r.up ? "lan" : "off", { ts: checkedAt, ip, method: r.method, verify: r.verify });
    res.json({ mac, ip, ...r, checkedAt });
  } catch (err) {
    sendError(res, "POST /api/devices/:mac/probe", err);
  }
});

// ---- alerts (UU-C-114) ---------------------------------------------------------------------
// A rule: a device (or every device), an app or category (or everything), and a daily limit
// on time in use (minutes) or data (bytes). Checked from the same report Usage shows, so an
// alert never disagrees with the screen; reads only SQLite and the cache (no UniFi).
function ruleLabel(r) {
  const what = r.appLabel || r.catLabel || "All traffic";
  const who = r.macLabel || (r.mac ? r.mac : "any device");
  return `${what} on ${who}`;
}

function evaluateAlerts(now = Date.now()) {
  const day = zonedDateKey(now);
  return db.listAlertRules().map((rule) => {
    let value = 0;
    try {
      const r = buildReport({ period: "today", mac: rule.mac || "", appId: rule.app || "all", category: rule.cat || "all" });
      value = rule.metric === "time" ? Math.round((r.time?.inUseMs || 0) / 60000) : r.totals?.bytes || 0;
    } catch (err) {
      logError("alerts evaluate", err);
    }
    const over = rule.enabled && value >= rule.limit;
    if (over) db.recordAlertEvent(rule.id, day, value, now);
    return { ...rule, label: ruleLabel(rule), today: { day, value, over } };
  });
}

// The connections behind one incident of the Security list (UU-C-153, UU-C-156).
app.get("/api/threats/blocked", (req, res) => {
  try {
    // One incident's connections: a device, a rule, a time span (UU-C-156).
    const mac = String(req.query.mac || "").toLowerCase();
    const rule = req.query.rule ? String(req.query.rule) : null;
    const site = req.query.site ? String(req.query.site) : null;
    const ad = req.query.kind === "ad";
    const from = Number(req.query.from) || 0;
    const to = (Number(req.query.to) || Date.now()) + 1;
    const have = flowstore.dayInfo();
    const ruleOf = systemLogRuleNames(insights.threats(from - 3600e3, to + 3600e3, { all: true }).items, insights.names());
    const rows = flowstore
      .blockedRows(dayKeysForRange(from, to).filter((d) => have.has(d)), from, to, mac)
      .filter((r) => (ad ? isAdBlock(r) : !isAdBlock(r) && ruleOf({ ...r, mac, first: r.t, last: r.t }) === rule))
      .map((r) => ({ ...r, ...splitHost(r.domain && r.domain !== "unknown" ? r.domain : r.ip) }))
      .filter((r) => !site || r.name === site);
    res.json({
      mac,
      device: insights.names()(mac),
      deviceIp: db.latestClientSamples().get(mac)?.ip || null,
      rule,
      n: rows.length,
      attempts: rows.slice(0, 200).map((r) => ({ t: r.t, site: r.name, ip: r.ip || null, service: r.service || null })),
    });
  } catch (err) {
    sendError(res, "GET /api/threats/blocked", err);
  }
});

// Wi-Fi join attempts (UU-C-146): per device, joins and failures by problem, for the last
// `days` (1 = since midnight); with `mac`, also that device's failed attempts.
app.get("/api/wifi-joins", (req, res) => {
  try {
    const now = Date.now();
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 1));
    // Or one stretch, `from` to `to` (UU-C-352): the hour open on Activity › Apps.
    const [a, b] = [Number(req.query.from), Number(req.query.to)];
    const stretch = a > 0 && b > a;
    const from = stretch ? a : days === 1 ? zonedMidnight(zonedDateKey(now)) : now - days * 86400e3;
    const to = stretch ? b : now + 1;
    const mac = req.query.mac ? String(req.query.mac).toLowerCase() : null;
    res.json({
      from,
      to: stretch ? b : now,
      days: stretch ? undefined : days,
      devices: wifijoins.summary(from, to, mac),
      failures: mac ? wifijoins.failures(from, to, mac) : undefined,
      problems: wifijoins.PROBLEMS,
      lastRunAt: wifijoins.state.lastRunAt || null,
      error: wifijoins.state.error,
    });
  } catch (err) {
    sendError(res, "GET /api/wifi-joins", err);
  }
});

// ---- networks, check-up, VPN (UU-C-378 to UU-C-380) -------------------------------------------
// A finished day's places no longer change: counted once.
const placesMemo = new Map();
function placesOfDay(key) {
  if (placesMemo.has(key)) return placesMemo.get(key);
  const rows = db.placeCounts(zonedMidnight(key), zonedMidnight(addDays(key, 1)));
  if (key < zonedDateKey(Date.now())) {
    if (placesMemo.size > 40) placesMemo.clear();
    placesMemo.set(key, rows);
  }
  return rows;
}
app.get("/api/networks", (req, res) => {
  try {
    const now = Date.now();
    const days = [1, 7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const start = zonedMidnight(addDays(zonedDateKey(now), -(days - 1)));
    const cfg = netconfig.stored();
    const nameOf = insights.names();
    const perDay = cache.readDays(dayKeysForRange(start, now)).perDay;
    const use = byPlace(perDay, placesOfDay, (ip) => insights.networkOfIp(ip)?.name || null);
    const latest = [...db.latestClientSamples().values()].filter((r) => now - r.ts < within(15 * 60e3, now));
    const online = latest.map((r) => ({ mac: r.mac, ip: r.ip, essid: r.essid, wired: r.wired }));
    // Without the hourly settings read (an older copy), the networks known by subnet.
    let nets = (cfg?.networks || []).filter((n) => n.subnet && !["wan", "vpn-client", "site-vpn"].includes(n.purpose));
    if (!nets.length) {
      try {
        nets = JSON.parse(db.getSetting("networks", "[]")).map((n) => ({ ...n, _id: n.name }));
      } catch {
        nets = [];
      }
    }
    const usage = (list, name) => list.find((x) => x.name === name) || { down: 0, up: 0, bytes: 0, devices: 0 };
    // People coming in by VPN are on the VPN card; their network only shows when data was seen on it.
    nets = nets.filter((n) => n.purpose !== "remote-user-vpn" || usage(use.networks, n.name).bytes > 0);
    const known = new Set(nets.map((n) => n.name));
    const wlans = (cfg?.wlans || []).filter((w) => w.enabled);
    const spoken = new Set(wlans.map((w) => w.name));
    res.json({
      days,
      at: cfg?.at || null,
      total: use.total,
      networks: [
        ...nets.map((n) => ({
          id: n._id, name: n.name, vlan: n.vlan, subnet: n.subnet, purpose: n.purpose || null, isolated: Boolean(n.isolated), internet: n.internet !== false,
          range: n.dhcp ? { from: n.from, to: n.to, used: n.leases, max: n.maxLeases } : null,
          wifi: wlans.filter((w) => w.network === n._id).map((w) => w.name),
          online: online.filter((d) => inSubnet(d.ip, n.subnet)).length,
          ...usage(use.networks, n.name),
          addresses: addressList(n, online, cfg?.reserved || [], nameOf),
        })),
        // Data of devices NetLens could not place, or on a network that is gone: shown, so it adds up.
        ...use.networks.filter((x) => !known.has(x.name)).map((x) => ({ id: x.name || "unknown", ...x, name: x.name || "Not known where", gone: true, online: 0, addresses: [], wifi: [] })),
      ],
      wifi: [
        ...wlans.map((w) => ({ name: w.name, bands: w.bands, network: nets.find((n) => n._id === w.network)?.name || null, online: online.filter((d) => !d.wired && d.essid === w.name).length, ...usage(use.wifi, w.name) })),
        ...use.wifi.filter((x) => !spoken.has(x.name)).map((x) => ({ ...x, name: x.name || "Not known how", cable: x.name === "By cable", online: x.name === "By cable" ? online.filter((d) => d.wired).length : online.filter((d) => !d.wired && d.essid === x.name).length })),
      ].sort((a, b) => b.bytes - a.bytes),
      vpn: vpn.summary(Math.max(days, 7), now),
      reach: reachTable(cfg, firewall.storedFirewall(), firewall.scheduleText),
    });
  } catch (err) {
    sendError(res, "GET /api/networks", err);
  }
});

// Two devices on one address, in at least 3 readings of the last hour: UniFi keeps a device that
// left listed for some minutes.
function duplicateAddresses(now, nameOf) {
  const seen = new Map();
  const by = new Map();
  for (const r of db.queryClientSamples(now - 3600e3, now + 1, null)) by.set(r.ts, [...(by.get(r.ts) || []), r]);
  for (const rows of by.values()) for (const d of sameAddress(rows.map((r) => ({ mac: r.mac, ip: r.ip, name: nameOf(r.mac) || r.mac })))) {
    const k = `${d.ip}|${[...d.macs].sort().join()}`;
    seen.set(k, { ...d, n: (seen.get(k)?.n || 0) + 1 });
  }
  return [...seen.values()].filter((d) => d.n >= 3);
}
// A device's name by its address now.
function deviceAtAddress() {
  const by = new Map();
  for (const c of db.listStoredClients()) if (c.ip) by.set(c.ip, c.name || c.hostname || null);
  return (ip) => by.get(ip) || null;
}
function buildCheckup() {
  const now = Date.now();
  let fw = null;
  try {
    fw = JSON.parse(db.getSetting("firewall", "null"));
  } catch {
    fw = null;
  }
  const gear = db.latestDeviceSamples().filter((d) => now - d.ts < 86400e3).map((d) => ({ name: d.name || d.model, upgradable: d.data?.upgradable, eol: d.data?.eol }));
  return checkup({ cfg: netconfig.stored(), firewall: fw, devices: gear, login: auth.hasPassword(), duplicates: duplicateAddresses(now, insights.names()), notify: notify.active().length > 0, deviceAt: deviceAtAddress() });
}
app.get("/api/checkup", (_req, res) => {
  try {
    res.json(buildCheckup());
  } catch (err) {
    sendError(res, "GET /api/checkup", err);
  }
});
app.get("/api/speedtest", (_req, res) => res.json(speedtest.status()));
app.post("/api/speedtest", async (_req, res) => {
  try {
    await speedtest.start();
    res.json(speedtest.status());
  } catch (err) {
    logError("POST /api/speedtest", err);
    res.status(502).json({ error: err.message });
  }
});
// Speed tests from a phone to NetLens (UU-C-395). Whose phone: by its address on your network, and
// never the reverse proxy it came through (UU-C-397).
async function testerNow(req, mac) {
  const { ip: address } = roomtest.sender(req.ip || req.socket.remoteAddress, req.headers);
  if (!mac && !address) return { mac: null, name: null };
  let live = [];
  try {
    live = await unifi.getStations();
  } catch {
    live = [];
  }
  const names = insights.names();
  const gear = new Map(db.latestDeviceSamples().map((d) => [String(d.mac).toLowerCase(), d.name || d.model]));
  const s = live.find((c) => (mac ? String(c.mac).toLowerCase() === mac : c.ip === address));
  const id = mac || (s ? String(s.mac).toLowerCase() : String((live.length ? null : db.listStoredClients().find((c) => c.ip === address))?.mac || "").toLowerCase()) || null;
  if (!id) return { mac: null, name: null };
  const old = s ? null : db.latestClientSamples().get(id);
  const wired = s ? Boolean(s.is_wired) : Boolean(old?.wired);
  const kbps = (v) => (Number(v) > 0 ? Math.round(Number(v) / 1000) : null);
  return {
    mac: id, name: names(id) || s?.name || s?.hostname || id, wired,
    ap: gear.get(String((s ? (wired ? s.sw_mac : s.ap_mac) : old?.ap_mac) || "").toLowerCase()) || null,
    band: wired ? null : insights.bandName(s ? s.radio : old?.radio) || null, signal: wired ? null : Number(s ? s.signal : old?.signal) || null,
    // UniFi's tx is towards the phone.
    link: s && !wired ? { down: kbps(s.tx_rate), up: kbps(s.rx_rate) } : null,
  };
}
const MAC_SHAPE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const macIn = (v) => (MAC_SHAPE.test(String(v || "").toLowerCase()) ? String(v).toLowerCase() : null);
app.get("/api/roomtest", async (req, res) => {
  try {
    const tests = roomtest.stored();
    res.json({ tests, rooms: roomtest.rooms(tests), me: { ...(await testerNow(req, null)), proxied: roomtest.sender(req.ip, req.headers).proxied } });
  } catch (err) {
    sendError(res, "GET /api/roomtest", err);
  }
});
app.get("/api/roomtest/ping", (_req, res) => res.set("Cache-Control", "no-store").json({ ok: true }));
app.post("/api/roomtest", async (req, res) => {
  try {
    const r = roomtest.result(req.body, Date.now());
    const id = roomtest.add({ ...r, ...(await testerNow(req, macIn(req.body?.mac))) });
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
// Another device for a saved test (UU-C-397): the access point, band and signal are that device's
// own reading closest to the test, or nothing when there is none within 10 minutes.
app.put("/api/roomtest/:id", (req, res) => {
  const mac = macIn(req.body?.mac);
  const t = roomtest.stored().find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: "This test is no longer kept" });
  if (!mac || !db.listStoredClients().some((c) => String(c.mac).toLowerCase() === mac)) return res.status(400).json({ error: "Choose one of your devices" });
  const s = roomtest.nearest(db.queryClientSamples(t.at - 10 * 60e3, t.at + 10 * 60e3, mac), t.at);
  const wired = Boolean(s?.wired);
  const gear = s && db.latestDeviceSamples().find((d) => String(d.mac).toLowerCase() === String(s.ap_mac || "").toLowerCase());
  roomtest.change(t.id, {
    mac, name: insights.names()(mac) || mac, wired, ap: gear ? gear.name || gear.model : null,
    band: s && !wired ? insights.bandName(s.radio) || null : null, signal: s && !wired ? s.signal || null : null, link: null,
  });
  res.json({ ok: true });
});
// Several at once (UU-C-398): a room's tests, or all of them; only the ones named.
app.delete("/api/roomtest", (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: "Which tests?" });
  roomtest.remove(ids.map(String));
  res.json({ ok: true });
});
app.delete("/api/roomtest/:id", (req, res) => {
  roomtest.remove([req.params.id]);
  res.json({ ok: true });
});
// Every statistic UniFi offers and what NetLens uses (UU-C-395).
app.get("/api/unifi/statistics", (_req, res) => res.json(statlist.shown() || { list: [] }));
app.get("/api/vpn", (req, res) => {
  try {
    res.json(vpn.summary(Math.min(90, Math.max(1, Number(req.query.days) || 30)), Date.now()));
  } catch (err) {
    sendError(res, "GET /api/vpn", err);
  }
});

// ---- messages to the owner (UU-C-381) ----------------------------------------------------------
const messageTime = (ms) => (zonedDateKey(ms) === zonedDateKey(Date.now()) ? zonedClock(ms) : momentText(ms));
// UniFi's equipment over the last day: since when is one offline, or when did it come back?
function equipmentNow(now) {
  return db.latestDeviceSamples().filter((d) => now - d.ts < 30 * 60e3 || now - d.ts < snapshotMinutes * 2.5 * 60e3).map((d) => {
    const rows = db.queryDeviceSamplesOf(d.mac, now - 86400e3, now + 1);
    const off = (r) => r.state === 0 || r.state === 11; // not updating or restarting its settings
    let i = rows.length - 1;
    const name = d.name || d.model || "A UniFi device";
    if (i < 0) return { mac: d.mac, name };
    if (off(rows[i])) {
      while (i > 0 && off(rows[i - 1])) i -= 1;
      return { mac: d.mac, name, offSince: rows[i].ts };
    }
    let back = null;
    while (i >= 0 && !off(rows[i])) back = rows[i--].ts;
    if (i < 0) return { mac: d.mac, name };
    while (i > 0 && off(rows[i - 1])) i -= 1;
    return { mac: d.mac, name, backAt: back, wasOffSince: rows[i].ts };
  });
}
async function collectMessages(now = Date.now()) {
  const c = notify.config();
  if (process.env.NETLENS_OFFLINE === "1" || !notify.active(c).length) return;
  const today = zonedDateKey(now);
  const body = await ask(`/api/findings?date=${today}`, () => findingsBody({ date: today }));
  const polled = db.latestWanSample()?.ts || null;
  notify.queue(
    notify.events({
      findings: body.findings || [],
      outages: lineOutages(db.wanSamplesIn(now - 2 * 86400e3, now + 1), now),
      equipment: equipmentNow(now),
      vpn: db.vpnSessions(now - 86400e3).filter((s) => s.kind === "server" || s.kind === "teleport"),
      tunnels: vpn.drops(db.vpnSessions(now - 7 * 86400e3), vpn.summary(1, now).vpns, now),
      consoleGone: polled && now - polled > Math.max(30 * 60e3, snapshotMinutes * 3 * 60e3) ? polled : null,
      now,
      clock: messageTime,
      told: notify.told,
      comings: watchedDevices(now).flatMap((w) => comings(db.presenceLog(w.mac, now - 14 * 86400e3), { after: w.after, now }).filter((e) => e.ts >= w.since && w[e.kind]).map((e) => ({ ...e, mac: w.mac, name: w.name }))),
    }),
    now
  );
}

// The last 7 finished days against the 7 before, from UniFi's daily totals per device.
async function weeklyReport(now = Date.now()) {
  const today = zonedDateKey(now);
  const first = addDays(today, -7), last = addDays(today, -1);
  const start = zonedMidnight(first), end = zonedMidnight(today);
  const nameOf = insights.names();
  const per = new Map();
  let bytes = 0, before = 0;
  const daysBefore = new Set();
  for (const r of db.queryDailyDevice(addDays(today, -14), last, null)) {
    const n = (r.rx || 0) + (r.tx || 0);
    if (r.day >= first) {
      bytes += n;
      per.set(r.mac, (per.get(r.mac) || 0) + n);
    } else {
      before += n;
      daysBefore.add(r.day);
    }
  }
  const week = await ask("/api/findings?days=7", () => findingsBody({ days: 7 }));
  const wan = db.wanSamplesIn(start, end);
  const say = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  // Not NetLens's own figures (nothing the owner can fix) and not new devices (they have a line).
  const needs = new Set((week.cards || []).filter((c) => c.group === "needs").flatMap((c) => c.items.map((i) => i.id)));
  const noteOf = (week.findings || []).find((f) => needs.has(f.id) && f.kind !== "data" && !String(f.id).startsWith("new-"));
  const setup = buildCheckup();
  const check = setup.counts || {};
  const weak = (week.findings || []).filter((f) => String(f.id).startsWith("wifi-") && f.level === "warn" && f.mac);
  return weekly({
    from: say(first), to: say(last), bytes, before: daysBefore.size === 7 ? before : 0,
    top: [...per].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([mac, n]) => ({ name: nameOf(mac) || "an unnamed device", bytes: n })),
    outages: lineOutages(wan, end).filter((o) => o.minutes >= 10), watched: wan.length > 0,
    fresh: db.firstSeenSince(start).filter((d) => d.ts < end).map((d) => nameOf(d.mac) || "an unnamed device"),
    weak: weak.map((f) => nameOf(f.mac) || "an unnamed device"),
    blocked: insights.threats(start, end).total,
    limits: db.alertEvents(first).filter((e) => e.day <= last).length,
    // What needs you most: a note of the week, else a wrong setting, else the weakest Wi-Fi.
    fix: noteOf?.title || setup.items.find((i) => i.level === "bad")?.title || weak[0]?.title || null,
    check: (check.bad || 0) + (check.warn || 0),
  });
}

// Every minute: is the weekly report due, does something wait to be sent?
let lastGoneCheck = 0;
async function messagesTick(now = Date.now()) {
  const c = notify.config();
  if (process.env.NETLENS_OFFLINE === "1" || !notify.active(c).length) return;
  // UniFi not answering means no update that would look, so look here too.
  if (now - lastGoneCheck > 10 * 60e3) {
    lastGoneCheck = now;
    await collectMessages(now);
  }
  const t = notify.localTime(now, tz);
  const key = `report-${t.day}`;
  if (notify.reportDue(c.report, t) && !notify.told(key) && c.since && now - c.since > 60e3) {
    const r = await weeklyReport(now);
    notify.queue([{ key, kind: "report", level: "info", ts: now, title: r.title, text: r.text }], now);
  }
  await notify.deliver({ now, tz });
}

// Devices the owner wants to hear about (UU-C-394), and how many messages each would have sent in
// the last 14 days with its settings.
function watchedDevices(now = Date.now(), c = notify.config()) {
  const nameOf = insights.names();
  const states = db.presenceNow();
  return c.watch.map((w) => ({
    ...w,
    name: nameOf(w.mac) || "an unnamed device",
    here: states.has(w.mac) ? states.get(w.mac).state !== "off" : null,
    recent: comings(db.presenceLog(w.mac, now - 14 * 86400e3), { after: w.after, now }).filter((e) => w[e.kind]).length,
  }));
}
app.get("/api/notify", (_req, res) => {
  try {
    res.json({ ...notify.shown(), watch: watchedDevices(), log: notify.log(), tz });
  } catch (err) {
    sendError(res, "GET /api/notify", err);
  }
});
app.put("/api/notify", (req, res) => {
  try {
    res.json({ ok: true, ...notify.save(req.body || {}), watch: watchedDevices() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/notify/test", async (req, res) => {
  try {
    await notify.test(String(req.body?.channel || ""));
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.get("/api/notify/topic", (_req, res) => res.json({ topic: notify.newTopic() }));
app.get("/api/notify/report", async (_req, res) => {
  try {
    res.json(await weeklyReport());
  } catch (err) {
    sendError(res, "GET /api/notify/report", err);
  }
});

app.get("/api/alerts", (req, res) => {
  try {
    // ?light=1 — the tab's count: today's recorded firings, no rule re-evaluated.
    if (req.query.light) {
      const today = zonedDateKey(Date.now());
      return res.json({ fired: db.alertEvents(today).filter((e) => e.day === today).length });
    }
    const rules = evaluateAlerts();
    const byId = new Map(rules.map((r) => [r.id, r]));
    const since = zonedDateKey(Date.now() - 30 * 86400e3);
    const events = db.alertEvents(since).map((e) => ({ ...e, label: byId.get(e.ruleId)?.label || "deleted rule", metric: byId.get(e.ruleId)?.metric, limit: byId.get(e.ruleId)?.limit }));
    res.json({ rules, events, today: zonedDateKey(Date.now()) });
  } catch (err) {
    sendError(res, "GET /api/alerts", err);
  }
});

app.post("/api/alerts", (req, res) => {
  try {
    const b = req.body || {};
    const metric = b.metric === "bytes" ? "bytes" : b.metric === "time" ? "time" : null;
    const limit = Math.round(Number(b.limit));
    if (!metric || !(limit > 0)) return res.status(400).json({ error: "Choose time or data and a limit above zero." });
    const str = (v, n = 200) => (v == null || v === "" ? null : String(v).slice(0, n));
    const id = db.addAlertRule({
      mac: str(b.mac, 17)?.toLowerCase() || null,
      macLabel: str(b.macLabel),
      app: str(b.app),
      appLabel: str(b.appLabel),
      cat: b.app ? null : str(b.cat),
      catLabel: b.app ? null : str(b.catLabel),
      metric,
      limit,
    });
    res.json({ ok: true, id });
  } catch (err) {
    sendError(res, "POST /api/alerts", err);
  }
});

app.post("/api/alerts/:id", (req, res) => {
  try {
    const n = db.setAlertRuleEnabled(Number(req.params.id), Boolean(req.body?.enabled));
    res.status(n ? 200 : 404).json({ ok: Boolean(n) });
  } catch (err) {
    sendError(res, "POST /api/alerts/:id", err);
  }
});

app.delete("/api/alerts/:id", (req, res) => {
  try {
    const n = db.deleteAlertRule(Number(req.params.id));
    res.status(n ? 200 : 404).json({ ok: Boolean(n) });
  } catch (err) {
    sendError(res, "DELETE /api/alerts/:id", err);
  }
});

// The busiest unnamed addresses of the last week, for the optional lookups (UU-C-367).
function nameAddresses() {
  if (!addresses.enabled()) return;
  const candidates = () => {
    const have = flowstore.dayInfo();
    const now = Date.now();
    return flowstore.unnamedAddresses(dayKeysForRange(now - 6 * 86400e3, now).filter((d) => have.has(d)));
  };
  addresses.refresh(candidates).then((n) => n && dataChanged()).catch((err) => logError("address names", err));
}

const momentText = (ms) => new Date(ms).toLocaleString("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });

// The activity log (UU-C-369): what the background work reports, and starts and updates of NetLens.
const WORK = {
  settle: ["direction", "settle", (n) => `Correcting download and upload of ${n} past day${n === 1 ? "" : "s"}. Long periods load a little slower until this is done.`, (n) => `Download and upload of ${n} past day${n === 1 ? "" : "s"} corrected.`],
  summaries: ["history", "summaries", (n) => `Preparing the summaries of ${n} past days. Long periods load slower until this is done.`, (n) => `Summaries of ${n} past days prepared.`],
};
function startActivity() {
  flowstore.onWork((what, done, total) => {
    const [kind, key, doing, finished] = WORK[what];
    const end = done === total;
    activity.progress(kind, `${key}:run`, end ? finished(total) : doing(total), { done, total, state: end ? "done" : "running" });
    // Kept under its own key, so the next run starts a new entry.
    if (end) db.renameActivity(`${key}:run`, `${key}:${Date.now()}`);
  });
  const version = process.env.APP_VERSION || "dev";
  const was = db.metaGet("activity_version");
  const first = !db.activityList(1).length;
  if (was !== version) activity.note("app", was ? `NetLens updated from ${was} to ${version}.` : `NetLens ${version} started. This log begins here.`);
  else activity.note("app", "NetLens started.");
  db.metaSet("activity_version", version);
  if (first) for (const at of flowstore.flipsKnown()) if (at) activity.note("direction", `Found before this log began: UniFi records connections the other way round since ${momentText(at)}. Download and upload are read correctly from then on.`);
  activity.prune();
}

async function snapshot() {
  try {
    const end = Date.now();
    const start = end - snapshotMinutes * 60 * 1000;
    const [online, traffic] = await Promise.all([
      unifi.listConnectedClients(),
      unifi.getTraffic(start, end),
      ensureDpi(),
    ]);
    db.saveClients(online);
    // Names only. The byte counts in a trailing 5-minute window are not usable: the
    // endpoint drops whatever sits on a window edge, so these samples under-counted and
    // were never comparable to the day totals. Time detail now comes from
    // cache.refreshBuckets (UU-C-043).
    for (const item of traffic) {
      db.saveClients([
        {
          mac: item.client.mac,
          name: item.client.name,
          hostname: item.client.hostname,
          type: item.client.wired ? "WIRED" : "WIRELESS",
          lastSeen: end,
          blocked: false,
        },
      ]);
    }
    // Today's and yesterday's day files, then the 5-minute buckets (warm does both). Only
    // refreshing buckets left a new day unopened after midnight: its buckets had no day file
    // to land in and were dropped, and today's flows only updated on a restart or Refresh —
    // three empty days on a container that ran past midnight (UU-F-075). Yesterday is listed
    // so the finished day gets its one closing read; a closed day costs no UniFi call.
    const todayKey = zonedDateKey(end);
    await cache.warm([dayJob(addDays(todayKey, -1)), dayJob(todayKey)], { mode: "delta" });
    // UniFi's System Log: connects, disconnects, roams, threats (UU-C-051).
    await siem.refreshSystemLog().catch((err) => logError("siem refreshSystemLog", err));
    // Live Wi-Fi quality, equipment health and WAN state (UU-C-056).
    await health.pollHealth().catch((err) => logError("health pollHealth", err));
    // How the network is set up, hourly, and who is connected through a VPN (UU-C-378, UU-C-379).
    const setup = await netconfig.refresh({ now: end });
    await speedtest.refresh({ now: end }).catch((err) => logError("speed tests", err));
    if (setup?.console?.version) await statlist.refresh(setup.console.version, end).catch((err) => logError("statistics list", err));
    if (setup) await vpn.refresh(end, setup, snapshotMinutes * 60e3).catch((err) => logError("vpn", err));
    // UniFi's per-device daily totals: fills lost days, 90+ days of history (UU-C-057).
    await health.refreshDaily(zonedDateKey).catch((err) => logError("health refreshDaily", err));
    // Old days misread on Network 11, put right once (UU-C-328).
    await regroupOldDays(end).catch((err) => logError("cache regroupOldDays", err));
    try {
      if (cache.checkDirection(todayKey, momentText)) dataChanged();
    } catch (err) {
      logError("cache checkDirection", err);
    }
    try {
      await selfCheck(end);
    } catch (err) {
      logError("selfcheck", err);
    }
    await health.refreshLocalNames().catch((err) => logError("health refreshLocalNames", err));
    // Nearby Wi-Fi networks and the internet line's 5-minute history, hourly (UU-C-239).
    await health.refreshAir().catch((err) => logError("health refreshAir", err));
    await health.refreshIpsDetails().catch((err) => logError("health refreshIpsDetails", err));
    // Known devices (new ones appear here) and network checks of the offline ones, in the
    // background — the snapshot does not wait, and an unfinished run skips the next (UU-C-124).
    unifi
      .getKnownClients()
      .then((known) => presence.refresh({ known, online, now: end }))
      .then(dataChanged)
      .catch((err) => logError("presence", err));
    // Wi-Fi join attempts (UU-C-146): UniFi keeps ~2 days, so read them every update.
    wifijoins.refresh(end).then(dataChanged).catch((err) => logError("wifijoins", err));
    // Rule names for blocks stored before they were kept, while UniFi still has them (UU-C-152).
    blockedrules.backfill(end, dayKeysForRange(end - 4 * 86400e3, end)).then(dataChanged).catch((err) => logError("blockedrules", err));
    // Addresses of watched sites, hourly, also in the background (UU-C-135).
    watchlist.refresh(end).catch((err) => logError("watchlist", err));
    nameAddresses();
    // Alert rules against today's fresh numbers (UU-C-114).
    try {
      evaluateAlerts(end);
    } catch (err) {
      logError("alerts", err);
    }
    db.metaSet("last_snapshot", end);
    dataChanged();
    // Messages (UU-C-381), once the background reads above had a moment to finish.
    setTimeout(() => collectMessages().catch((err) => logError("messages", err)), 15000).unref?.();
    console.log(`snapshot clients=${online.length} today flows=${cache.status().keys.find((k) => k.key === todayKey)?.flows ?? 0}`);
  } catch (err) {
    logError("snapshot", err);
  }
}

const dist = path.join(appRoot, "dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  // v2 is a second release served from the same build: /v2 gets its own entry, and the
  // catch-all below must not swallow it or deep links would render the classic view.
  app.get(/^\/v2(\/.*)?$/, (_req, res) => {
    res.sendFile(path.join(dist, "v2", "index.html"));
  });
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(dist, "index.html"));
  });
}

const url = `http://${BIND === "0.0.0.0" ? "127.0.0.1" : BIND}:${port}`;

function launchBrowser() {
  if (process.platform === "win32") exec(`cmd /c start "" "${url}"`);
  else exec(`xdg-open "${url}"`);
}

let snapshotTimer = null;
let httpServer = null;
// The finished parts of the devices' readings, added up once (UU-C-349): one at a time, so the 90
// days of a first start never hold up a page. Later there is one new part every 6 hours.
function saveDeviceSums() {
  try {
    if (insights.saveDeviceSums()) setTimeout(saveDeviceSums, 20).unref?.();
    else setTimeout(saveDeviceSums, 15 * 60e3).unref?.();
  } catch (err) {
    logError("device sums", err);
    setTimeout(saveDeviceSums, 15 * 60e3).unref?.();
  }
}

// One snapshot at a time: a slow one is not stacked on, and shutdown can wait for it.
let snapshotRun = null;
function runSnapshot() {
  if (!snapshotRun) snapshotRun = snapshot().finally(() => (snapshotRun = null));
  return snapshotRun;
}

export function startHttpServer({ openBrowser = false } = {}) {
  return new Promise((resolve, reject) => {
    if (httpServer?.listening) {
      resolve({ url, port, alreadyRunning: true, close: closeHttpServer });
      return;
    }
    httpServer = app.listen(port, BIND, () => {
      console.log(`NetLens on ${url}${BIND === "0.0.0.0" ? ` (listening on all interfaces, port ${port})` : ""}`);
      console.log(`Database: ${databaseDir}`);
      // NETLENS_OFFLINE=1: serve the stored data without ever talking to UniFi — used to
      // compare report output before and after a change on a frozen copy (UU-C-060).
      const offline = process.env.NETLENS_OFFLINE === "1";
      try {
        startActivity();
      } catch (err) {
        logError("activity log", err);
      }
      if (!offline) runSnapshot();
      if (!offline) setInterval(() => messagesTick().catch((err) => logError("messages", err)), 60e3).unref?.();
      if (!offline && !snapshotTimer) snapshotTimer = setInterval(runSnapshot, snapshotMinutes * 60 * 1000);
      // SIEM logs forwarded by syslog-ng (UU-C-050): listen if a port is set.
      siem.configure();
      // Read-only pages on worker threads (UU-C-210); started now that the schema is current.
      viewpool.start(new URL(import.meta.url), (m) => m.sessionDests && flowstore.saveSessionDests(m.sessionDests));
      setTimeout(saveDeviceSums, 3000).unref?.();
      if (!offline) {
        cache
          .warm(defaultCacheJobs(), { mode: "delta" })
          .then(dataChanged)
          .catch((err) => logError("cache warmup", err));
      }
      if (openBrowser) launchBrowser();
      resolve({ url, port, alreadyRunning: false, close: closeHttpServer });
    });
    httpServer.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        console.log(`Already running at ${url}`);
        // The listen callback can win the race and fire before this does, so this
        // process may already have started the snapshot timer and a cache warm.
        // Leaving it alive produced a headless twin that polled UniFi every 5 min and
        // wrote usage_samples while serving nothing. Stop the work, then step aside.
        if (snapshotTimer) {
          clearInterval(snapshotTimer);
          snapshotTimer = null;
        }
        resolve({ url, port, alreadyRunning: true, close: closeHttpServer });
        if (launchedDirectly) setTimeout(() => process.exit(0), 50);
        return;
      }
      reject(err);
    });
  });
}

export function closeHttpServer() {
  return new Promise((resolve) => {
    if (snapshotTimer) {
      clearInterval(snapshotTimer);
      snapshotTimer = null;
    }
    if (!httpServer) {
      resolve();
      return;
    }
    httpServer.close(() => resolve());
    httpServer.closeIdleConnections?.();
    httpServer = null;
  });
}

process.on("uncaughtException", (err) => logError("uncaughtException", err));
process.on("unhandledRejection", (err) => logError("unhandledRejection", err));

// A view worker loads this same file (its argv still names it), so it is never "launched".
const launchedDirectly =
  !VIEW_WORKER && Boolean(process.argv[1]) && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

// View mode: serve the main thread on a loopback port it is told about (UU-C-210).
if (VIEW_WORKER) {
  const server = app.listen(0, "127.0.0.1", () => parentPort.postMessage({ ready: true, port: server.address().port }));
}

// Clean shutdown on docker stop / Ctrl+C (UU-C-142). Node as PID 1 ignores SIGTERM unless it
// listens for it, so Docker used to wait 10 s and kill the process mid-write. Now: stop taking
// requests and starting snapshots, let a running fetch finish (8 s cap, inside Docker's 10 s),
// close the syslog listener, checkpoint and close both databases, exit 0. Day files are
// written atomically and every DB write is a transaction, so the cap cannot leave half a day.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal}: shutting down`);
  const cap = new Promise((resolve) => setTimeout(() => resolve("timeout"), 8000).unref());
  try {
    await closeHttpServer();
    const waited = await Promise.race([Promise.all([snapshotRun, cache.idle()].map((p) => Promise.resolve(p).catch(() => {}))), cap]);
    if (waited === "timeout") console.log("shutdown: a fetch was still running after 8 s; it is repeated on the next start");
    siem.stopListener();
    flowstore.close();
    db.close();
    console.log("shutdown complete");
    process.exit(0);
  } catch (err) {
    logError("shutdown", err);
    process.exit(1);
  }
}

if (launchedDirectly) {
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => shutdown(sig));
  startHttpServer({
    openBrowser: process.argv.includes("--open") || process.env.UNIFI_OPEN_BROWSER === "1",
  }).catch((err) => {
    logError("server start", err);
    process.exit(1);
  });
}
