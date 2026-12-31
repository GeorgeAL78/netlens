import fs from "node:fs";
import path from "node:path";
import { databaseDir } from "./paths.js";
import * as unifi from "./unifi.js";
import { annotateFlow, reclassifyCachedRow, nameBareIpFlows, CLASSIFIER_VERSION } from "./classify.js";
import { logError } from "./log.js";
import { fetchBlocks, fetchBuckets, fetchHourly, fetchTotal, BUCKET_REACH_MS, HOUR_MS } from "./buckets.js";
import { addTraffic, trafficTotal, finishedTotal } from "./trafficwindows.js";
import { fixMorning, isLumped, regroup } from "./regroup.js";
import * as flowstore from "./flowstore.js";
import * as direction from "./direction.js";
import * as activity from "./activity.js";
import * as db from "./db.js";
import { local } from "./stamp.js";
import { VIEW_WORKER } from "./role.js";

const BUCKET_SETTLE_MS = 30 * 60 * 1000;
// Bumped when 5-minute buckets on disk are known to be wrong, forcing one full re-read of
// UniFi's last ~23 h. 2 = after the settle overlap, no longer short at every seam (UU-F-049).
// 3 = by Network 11's window rules; its older 5-minute rows held whole hours (UU-F-167).
const BUCKET_VERSION = 3;

// One storage unit = one local day. `today`, `yesterday` and `custom:<date>` each
// resolve to a single day; `7d` composes seven of them and stores nothing of its own.
// Named ranges that slide (the old `yesterday` / `7d` buckets) could not be pruned or
// evicted, which is what inflated totals and grew the cache to 399 MB.
const cacheDir = path.join(databaseDir, "cache");
const legacyFile = path.join(databaseDir, "unifi-cache.json");
const OVERLAP_MS = 60 * 1000;
// Keep 90 days on disk (30 until UU-C-211), but only ever ask UniFi for the recent window (see
// FETCH_DAYS in index.js). Days age out of RETAIN_DAYS long after they stop being
// fetched, so "Pick a day" reaches back 90 days while console load stays flat.
export const RETAIN_DAYS = 90;

const days = new Map();
let lastError = null;
let warmup = null;

function dayEntry(dayKey, start, end) {
  return {
    dayKey,
    start,
    end,
    traffic: [],
    // Flows live in flows.db (server/flowstore.js); only their count is kept here.
    flowCount: 0,
    // 5-minute DPI rows [t, mac, appId, catId, rx, tx, act] and the [from, to) spans they
    // cover. Outside a span there is no time detail for that part of the day.
    buckets: [],
    bucketSpans: [],
    coveredThrough: 0,
    fetchedAt: 0,
    closedTrafficRead: false,
    warming: false,
    pending: null,
  };
}

function dayFile(dayKey) {
  return path.join(cacheDir, `day-${dayKey}.json`);
}

function flowId(flow) {
  return flow.id || `${flow.t}|${flow.mac}|${flow.domain}|${flow.bytes}`;
}

// Flows are classified once, here, and stored already annotated. /api/report used to
// re-run annotateFlow over every cached flow on every request — measured at 229,978
// flows / 2369 ms, while the filtering it fed took 4 ms. The stored row is also
// smaller than the raw slim flow, since the nested source/destination/traffic_data
// objects collapse away. Trade-off: editing a rule in classify.js now needs a
// Refetch all to take effect, instead of applying on the next request.
// History files and old day files from before UU-C-191 carry rows with down and up swapped.
// Version 2 counted every record the old way, so rows after a flip are swapped too (UU-C-365).
export const FLOW_DIRECTION = 3;
const swapRow = (r) => ({ ...r, bytesRx: r.bytesTx, bytesTx: r.bytesRx });
const rowsWithDirection = (holder, rows) =>
  holder.flowDirection === FLOW_DIRECTION
    ? rows
    : rows.map((r) => (r && typeof r.app === "string" && typeof r.t === "number" && flowstore.turned(r.t) === (holder.flowDirection === 2) ? swapRow(r) : r));

function toCachedFlow(raw) {
  if (raw && typeof raw.app === "string" && typeof raw.t === "number") return raw;
  const old = annotateFlow(raw);
  const row = flowstore.turned(old.t) ? swapRow(old) : old;
  if (raw?.id != null) row.id = raw.id;
  return row;
}

// Safe only across disjoint windows. Day buckets never overlap, and within a day the
// delta traffic window starts exactly at coveredThrough with no overlap, so every
// byte is counted once.
function mergeTraffic(base, delta) {
  const byMac = new Map();
  for (const item of base || []) {
    byMac.set(item.client.mac, {
      client: { ...item.client },
      usage: item.usage.map((u) => ({ ...u })),
    });
  }
  for (const item of delta || []) {
    const cur = byMac.get(item.client.mac);
    if (!cur) {
      byMac.set(item.client.mac, {
        client: { ...item.client },
        usage: item.usage.map((u) => ({ ...u })),
      });
      continue;
    }
    const apps = new Map(cur.usage.map((u) => [`${u.appId}:${u.catId}`, u]));
    for (const u of item.usage) {
      const key = `${u.appId}:${u.catId}`;
      const prev = apps.get(key);
      if (!prev) {
        cur.usage.push({ ...u });
        apps.set(key, cur.usage[cur.usage.length - 1]);
        continue;
      }
      prev.bytesRx += u.bytesRx;
      prev.bytesTx += u.bytesTx;
      prev.totalBytes += u.totalBytes;
      prev.activitySeconds += u.activitySeconds;
    }
  }
  return [...byMac.values()];
}

function mergeFlows(base, delta) {
  const seen = new Set();
  const out = [];
  for (const flow of [...(delta || []), ...(base || [])]) {
    const id = flowId(flow);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(flow);
  }
  return out;
}

function clampFlows(flows, start, end) {
  return (flows || []).filter((flow) => {
    const t = Number(flow.t || 0);
    return t >= start && t < end;
  });
}

// UniFi's v2 traffic endpoint returns an empty result for short windows and for a
// window spanning exactly 86400000 ms — which is precisely what a calendar day is, so
// closed days came back with no traffic at all and the Apps table rendered empty.
// Measured against the live console: [start, end] -> 0 clients, [start, end - 1000] ->
// 41 clients / 136 GB for the same day. So read a closed day as one whole-day request
// one second short of the boundary, rather than accumulating short delta windows that
// would each return nothing.
const DAY_END_NUDGE_MS = 1000;

// Where the window has to start depends on UniFi's version: see trafficwindows.js.
async function readClosedDayTraffic(start, end) {
  return fetchTotal(start, end - DAY_END_NUDGE_MS);
}

// Which rules an open day's stored total was read with. 1 = with the hour before midnight added on
// Network 11: the first right read is much lower, which must not look like UniFi's counters
// starting over (openDayTraffic).
const TRAFFIC_READ = 2;
function openTotal(entry, fresh, now, to) {
  if (entry.trafficRead !== TRAFFIC_READ && !entry.trafficBase && fresh.length) return { traffic: fresh, trafficBase: null, trafficTo: to };
  return openDayTraffic(entry.dayKey, entry, fresh, now, to);
}

function persistDay(entry) {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmp = `${dayFile(entry.dayKey)}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({
        dayKey: entry.dayKey,
        start: entry.start,
        end: entry.end,
        coveredThrough: entry.coveredThrough,
        fetchedAt: entry.fetchedAt,
        classifierVersion: CLASSIFIER_VERSION,
        closedTrafficRead: Boolean(entry.closedTrafficRead),
        traffic: entry.traffic,
        trafficBase: entry.trafficBase || null,
        trafficRead: entry.trafficRead || 0,
        trafficTo: entry.trafficTo || 0,
        // In flows.db since UU-C-062. An old file that still has a non-empty array is
        // migrated on restore.
        flows: [],
        flowsInDb: true,
        buckets: entry.buckets || [],
        bucketSpans: entry.bucketSpans || [],
        hourlyRead: Number(entry.hourlyRead) || 0,
        fineSpans: entry.fineSpans || [],
        bucketVersion: entry.bucketVersion || 0,
      })
    );
    fs.renameSync(tmp, dayFile(entry.dayKey));
  } catch (err) {
    // A write failure must not fail the fetch that produced the data.
    lastError = `cache write failed: ${err.message}`;
    logError("cache persistDay", err, { dayKey: entry.dayKey });
  }
}

// ---- Export / import (UU-C-066) ------------------------------------------------------
//
// Settings > History > Export writes every saved day as one self-contained object (the day
// file plus its flows from flows.db); Import takes such days from another installation —
// or this one, as a restore — while running. Old PC day files (flows inside the JSON) have
// the same shape, so they import the same way.

// Each saved day, oldest first, with its flows. A generator, so an export streams one day
// at a time instead of holding the whole history.
export function* exportDays() {
  for (const dayKey of cachedDayKeys()) {
    const e = days.get(dayKey);
    if (!e?.fetchedAt) continue;
    yield {
      dayKey,
      start: e.start,
      end: e.end,
      coveredThrough: e.coveredThrough,
      fetchedAt: e.fetchedAt,
      classifierVersion: CLASSIFIER_VERSION,
      closedTrafficRead: Boolean(e.closedTrafficRead),
      traffic: e.traffic,
      // The flows follow the day as {type:"flows"} chunks (flowstore.iterDay).
      flows: [],
      flowsFollow: e.flowCount || 0,
      flowDirection: FLOW_DIRECTION,
      flowsInDb: false,
      buckets: e.buckets || [],
      bucketSpans: e.bucketSpans || [],
      hourlyRead: Number(e.hourlyRead) || 0,
      fineSpans: e.fineSpans || [],
      bucketVersion: e.bucketVersion || 0,
    };
  }
}

// Bring flows of any vintage to the current shape and classifier.
function currentFlows(source, classifier) {
  const stale = Number(classifier || 0) !== CLASSIFIER_VERSION;
  const flows = (source || []).map((f) => {
    const row = toCachedFlow(f);
    return stale ? reclassifyCachedRow(row) : row;
  });
  return stale ? nameBareIpFlows(flows) : flows;
}

// One imported day. A day this installation does not have is added; one it has is replaced
// only when the imported copy holds more traffic (a container started mid-day has a partial
// day). Days past RETAIN_DAYS are skipped (restore would evict them), and so is a day being
// fetched right now. Returns "added" | "replaced" | "kept" | "old" | "busy" | "bad".
// What importDay would do with this day, without doing it — so an import only collects a
// day's flow chunks when the day will actually be taken.
export function importVerdict(incoming) {
  const dayKey = String(incoming?.dayKey || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || !incoming.fetchedAt || !Array.isArray(incoming.traffic)) return "bad";
  if (Number(incoming.end) < Date.now() - RETAIN_DAYS * 86400000) return "old";
  const current = days.get(dayKey);
  if (current?.pending || current?.warming) return "busy";
  if (current?.fetchedAt && trafficTotal(incoming.traffic) <= trafficTotal(current.traffic)) return "kept";
  return current?.fetchedAt ? "replaced" : "added";
}

export function importDay(incoming) {
  const verdict = importVerdict(incoming);
  if (verdict !== "added" && verdict !== "replaced") return verdict;
  const dayKey = incoming.dayKey;
  const current = days.get(dayKey);
  const carried = !incoming.flowsInDb && (incoming.flows || []).length > 0;
  let flowCount = current?.flowCount || 0;
  if (carried) {
    const flows = currentFlows(rowsWithDirection(incoming, incoming.flows), incoming.classifierVersion);
    flowstore.writeDay(dayKey, flows, CLASSIFIER_VERSION);
    flowCount = flows.length;
  }
  // An imported day without flows keeps the flows this installation already had for it.
  const entry = {
    dayKey,
    start: Number(incoming.start),
    end: Number(incoming.end),
    traffic: incoming.traffic,
    flowCount,
    buckets: incoming.buckets || [],
    bucketSpans: incoming.bucketSpans || [],
    hourlyRead: Number(incoming.hourlyRead) || 0,
    fineSpans: incoming.fineSpans || (incoming.hourlyRead ? [] : incoming.bucketSpans || []),
    bucketVersion: Number(incoming.bucketVersion || 0),
    coveredThrough: Number(incoming.coveredThrough || incoming.end || 0),
    fetchedAt: Number(incoming.fetchedAt),
    classifierVersion: CLASSIFIER_VERSION,
    closedTrafficRead: Boolean(incoming.closedTrafficRead),
    warming: false,
    pending: null,
  };
  fitBucketsToTotals(entry);
  days.set(dayKey, entry);
  persistDay(entry);
  return verdict;
}

function restore() {
  try {
    if (!fs.existsSync(cacheDir)) return;
    const cutoff = Date.now() - RETAIN_DAYS * 86400000;
    let evicted = 0;
    let upgradedDays = 0;
    let migratedDays = 0;
    const flowDays = flowstore.dayInfo();
    for (const name of fs.readdirSync(cacheDir)) {
      const match = /^day-(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
      if (!match) continue;
      const file = path.join(cacheDir, name);
      try {
        const entry = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!entry?.fetchedAt || Number(entry.end) < cutoff) {
          fs.rmSync(file, { force: true });
          flowstore.deleteDay(match[1]);
          evicted += 1;
          continue;
        }
        // Days written before flows were annotated at rest are upgraded in place,
        // once, rather than thrown away and refetched. The same pass re-runs
        // classification when the classifier has moved on, so naming improvements reach
        // cached days without touching UniFi. Row-level reclassification works from each
        // row's stored `domain`; the whole-day pass that follows also names bare-IP rows
        // from other flows in the same day where UniFi resolved that address.
        let upgraded = false;
        const dayKey = match[1];
        const stored = flowDays.get(dayKey);
        // Flows still in the JSON (written before UU-C-062) move into flows.db now; the file
        // is then rewritten without them. A file whose flows are already in the database
        // only needs them back when the classifier has moved on.
        const inFile = !entry.flowsInDb && (entry.flows || []).length > 0;
        const fileClassifier = Number(entry.classifierVersion || 0);
        let flowCount = stored?.count || 0;
        let source = null;
        let classifier = CLASSIFIER_VERSION;
        if (inFile) {
          source = rowsWithDirection(entry, entry.flows);
          classifier = fileClassifier;
        } else if (stored && stored.classifier !== CLASSIFIER_VERSION) {
          source = flowstore.readDay(dayKey);
          classifier = stored.classifier;
        }
        if (source) {
          const stale = classifier !== CLASSIFIER_VERSION;
          let changed = inFile;
          const flows = source.map((f) => {
            let row = toCachedFlow(f);
            if (row !== f) changed = true;
            if (stale) {
              const re = reclassifyCachedRow(row);
              if (re !== row) row = re;
            }
            return row;
          });
          if (stale) changed = true;
          const flows2 = stale ? nameBareIpFlows(flows) : flows;
          if (changed || !stored) {
            flowstore.writeDay(dayKey, flows2, CLASSIFIER_VERSION);
            upgraded = true;
            if (inFile) migratedDays += 1;
          }
          flowCount = flows2.length;
        } else if (!entry.flowsInDb) {
          upgraded = true;
        }
        const restored = {
          dayKey: match[1],
          start: Number(entry.start),
          end: Number(entry.end),
          traffic: entry.traffic || [],
          trafficBase: entry.trafficBase || null,
          trafficRead: entry.trafficRead || 0,
          trafficTo: entry.trafficTo || 0,
          flowCount,
          buckets: entry.buckets || [],
          bucketSpans: entry.bucketSpans || [],
          hourlyRead: Number(entry.hourlyRead) || 0,
          fineSpans: entry.fineSpans || (entry.hourlyRead ? [] : entry.bucketSpans || []),
          bucketVersion: Number(entry.bucketVersion || 0),
          coveredThrough: Number(entry.coveredThrough || entry.end || 0),
          fetchedAt: Number(entry.fetchedAt),
          classifierVersion: CLASSIFIER_VERSION,
          closedTrafficRead: Boolean(entry.closedTrafficRead),
          warming: false,
          pending: null,
        };
        days.set(dayKey, restored);
        if (upgraded) {
          persistDay(restored);
          upgradedDays += 1;
        }
      } catch (err) {
        // One corrupt day must not cost the others.
        logError("cache restore day", err, { file: name });
        fs.rmSync(file, { force: true });
        try { flowstore.deleteDay(match[1]); } catch { /* the next write replaces it */ }
      }
    }
    console.log(
      `cache restored days=${days.size} from ${cacheDir}` +
        (upgradedDays ? ` (re-annotated ${upgradedDays} day file(s) in place, classifier v${CLASSIFIER_VERSION})` : "") +
        (migratedDays ? ` (moved the flows of ${migratedDays} day(s) into flows.db)` : "") +
        (evicted ? ` (evicted ${evicted} past ${RETAIN_DAYS}d)` : "")
    );
    if (fs.existsSync(legacyFile)) {
      console.log(
        `cache: legacy ${legacyFile} is superseded by per-day files and is no longer read — safe to delete`
      );
    }
    // Flows of a day that no longer has a day file (evicted while stopped, or removed).
    for (const day of flowDays.keys()) if (!days.has(day)) flowstore.deleteDay(day);
  } catch (err) {
    logError("cache restore", err);
  }
}

// A view worker's copy of the days (UU-C-210): the day files as the main thread last wrote
// them, nothing deleted, upgraded or migrated (the main thread did that at its start). Each
// file is re-read only when it changed on disk; every day's connection-record count comes
// fresh from flows.db.
const fileStamp = new Map();
function dayFromFile(dayKey, entry, flowDays) {
  return {
    dayKey,
    start: Number(entry.start),
    end: Number(entry.end),
    traffic: entry.traffic || [],
    trafficBase: entry.trafficBase || null,
    trafficRead: entry.trafficRead || 0,
    trafficTo: entry.trafficTo || 0,
    flowCount: flowDays.get(dayKey)?.count || 0,
    buckets: entry.buckets || [],
    bucketSpans: entry.bucketSpans || [],
    hourlyRead: Number(entry.hourlyRead) || 0,
    fineSpans: entry.fineSpans || (entry.hourlyRead ? [] : entry.bucketSpans || []),
    bucketVersion: Number(entry.bucketVersion || 0),
    coveredThrough: Number(entry.coveredThrough || entry.end || 0),
    fetchedAt: Number(entry.fetchedAt),
    classifierVersion: CLASSIFIER_VERSION,
    closedTrafficRead: Boolean(entry.closedTrafficRead),
    warming: false,
    pending: null,
  };
}
export function reloadChanged() {
  if (!fs.existsSync(cacheDir)) return;
  const cutoff = Date.now() - RETAIN_DAYS * 86400000;
  const flowDays = flowstore.dayInfo();
  const seen = new Set();
  for (const name of fs.readdirSync(cacheDir)) {
    const match = /^day-(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
    if (!match) continue;
    const dayKey = match[1];
    const file = path.join(cacheDir, name);
    try {
      const st = fs.statSync(file);
      const stamp = `${st.mtimeMs}:${st.size}`;
      seen.add(dayKey);
      const cur = days.get(dayKey);
      if (cur && fileStamp.get(dayKey) === stamp) {
        cur.flowCount = flowDays.get(dayKey)?.count || 0;
        continue;
      }
      const entry = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!entry?.fetchedAt || Number(entry.end) < cutoff) {
        days.delete(dayKey);
        continue;
      }
      days.set(dayKey, dayFromFile(dayKey, entry, flowDays));
      fileStamp.set(dayKey, stamp);
    } catch {
      // Being replaced right now (written to .tmp, then renamed): keep the copy we have.
    }
  }
  for (const k of [...days.keys()]) if (!seen.has(k)) days.delete(k);
}

if (VIEW_WORKER) reloadChanged();
else restore();

export function hasDay(dayKey) {
  return Boolean(days.get(dayKey)?.fetchedAt);
}

export function cachedDayKeys() {
  return [...days.keys()].filter(hasDay).sort();
}

// Which way round the connection records count, held against UniFi's usage per device (UU-C-365):
// every stored day once per installation, then the last few at each update. Returns true when it found
// that they had turned.
let directionChecked = db.metaGet("direction_checked") === "1";
export function checkDirection(todayKey, when = (ms) => new Date(ms).toISOString()) {
  if (VIEW_WORKER) return false;
  let found = false;
  const t0 = Date.now();
  for (let round = 0; round < 6; round += 1) {
    const all = [...flowstore.dayInfo().values()].filter((d) => d.count > 0 && days.get(d.day)?.traffic?.length).map((d) => d.day).sort();
    const list = (directionChecked && !found ? all.slice(-4) : all).map((day) => {
      const usage = new Map(days.get(day).traffic.map((c) => [c.client.mac, { down: c.usage.reduce((n, u) => n + (u.bytesRx || 0), 0), up: c.usage.reduce((n, u) => n + (u.bytesTx || 0), 0) }]));
      return { day, verdict: direction.verdict(direction.agreement(flowstore.daySplit(day), usage)) };
    });
    const from = direction.turnedFrom(list);
    if (!from) break;
    // The last few days only say that something changed; when it did takes them all.
    if (directionChecked && !found) {
      directionChecked = false;
      continue;
    }
    let at = 0;
    if (from.before) {
      const i = all.indexOf(from.before);
      const known = direction.habits(flowstore.pairSplit(all.slice(Math.max(0, i - 3), i + 1)));
      const between = all.slice(i, all.indexOf(from.day) + 1);
      at = direction.turningPoint(flowstore.pairRows(between), known)?.at ?? days.get(from.day).start;
    }
    if (!flowstore.addFlip(at, todayKey)) break;
    found = true;
    activity.note("direction", `UniFi records connections the other way round ${at ? `since ${when(at)}` : "on this console"}. Download and upload are now read correctly from then on; past days follow in the background.`);
  }
  if (!directionChecked || found) console.log(`connection direction checked in ${Date.now() - t0} ms`);
  if (!directionChecked) db.metaSet("direction_checked", "1");
  directionChecked = true;
  return found;
}

export function status() {
  const keys = [...days.entries()].map(([key, entry]) => ({
    key,
    fetchedAt: entry.fetchedAt || null,
    warming: Boolean(entry.warming),
    coveredThrough: entry.coveredThrough || null,
    trafficClients: entry.traffic?.length || 0,
    flows: entry.flowCount || 0,
  }));
  const fetched = keys.filter((k) => k.fetchedAt).map((k) => k.fetchedAt);
  return {
    warming: keys.some((k) => k.warming) || Boolean(warmup && !warmup.done),
    ready: fetched.length > 0,
    fetchedAt: fetched.length ? Math.max(...fetched) : null,
    error: lastError,
    keys,
  };
}

// Read-only compose across whole local days. Never touches UniFi: a report renders
// whatever is cached, and the header's cache age says how old that is.
export function readDays(dayKeys) {
  const present = (dayKeys || []).map((k) => days.get(k)).filter(Boolean);
  let traffic = [];
  let fetchedAt = 0;
  for (const entry of present) {
    traffic = mergeTraffic(traffic, entry.traffic);
    if (entry.fetchedAt > fetchedAt) fetchedAt = entry.fetchedAt;
  }
  const buckets = [];
  const bucketSpans = [];
  // Only real 5-minute detail (bucketSpans also counts hours kept as hourly totals).
  const fineSpans = [];
  for (const entry of present) {
    for (const row of entry.buckets || []) buckets.push(row);
    for (const span of entry.bucketSpans || []) bucketSpans.push(span);
    for (const span of entry.fineSpans || []) fineSpans.push(span);
  }
  return {
    traffic,
    // The days whose flows the report may query from flows.db, in order.
    flowDays: present.filter((e) => e.flowCount > 0).map((e) => e.dayKey),
    buckets,
    bucketSpans,
    fineSpans,
    // Each day's own DPI totals, for a daily chart that adds up to the header exactly.
    perDay: present.map((e) => ({
      dayKey: e.dayKey,
      start: e.start,
      end: e.end,
      traffic: e.traffic,
      coveredThrough: e.coveredThrough || 0,
      fetchedAt: e.fetchedAt || 0,
    })),
    fetchedAt,
    missingDays: (dayKeys || []).filter((k) => !days.has(k)),
  };
}

export async function loadDay(dayKey, start, end, { mode = "read" } = {}) {
  const cur = days.get(dayKey) || dayEntry(dayKey, start, end);

  if (mode === "read") return cur;
  if (cur.pending && mode !== "full") return cur.pending;

  const now = Date.now();
  const fetchTo = Math.min(end, now);
  const full = mode === "full" || !cur.fetchedAt;
  const fetchFrom = full ? start : Math.max(start, cur.coveredThrough || start);

  const dayClosed = now >= end;

  // Self-heal days cached before the closed-day traffic read existed. Keying this on
  // "has flows" was wrong: UniFi keeps traffic longer than flows, so a day can hold
  // real traffic and no flows at all — 2026-09-14 had 412 GB behind zero flows and
  // never repaired. Track whether the whole-day read has been done instead, so every
  // day is retried exactly once and a genuinely empty day is not refetched forever.
  const needsTrafficRepair =
    dayClosed && Boolean(cur.fetchedAt) && !cur.traffic.length && !cur.closedTrafficRead;

  // A finished day already covered end-to-end needs nothing (REVIEW rule 3).
  if (!full && !needsTrafficRepair && fetchFrom >= fetchTo - 5000) return cur;
  if (!needsTrafficRepair && fetchFrom >= fetchTo) return cur;

  const pending = (async () => {
    lastError = null;
    // Flows dedupe by id, so re-reading the last minute is free insurance against a
    // flow that landed mid-fetch. Traffic is summed, so it must not overlap at all —
    // that overlap was the 60-second double-count.
    const flowFrom = Math.max(start, fetchFrom - OVERLAP_MS);
    // An open day is read whole too, from midnight to now, and replaces what we had.
    // Summing delta windows lost traffic: the endpoint drops whatever sits on a window
    // edge, so every delta seam was a place for bytes to fall through (UU-C-043).
    const openTo = bucketsThrough() > start ? Math.min(fetchTo, bucketsThrough()) : fetchTo;
    const [trafficRows, flowDelta] = await Promise.all([
      // An open day's total stops where its 5-minute buckets stop, so the chart and the
      // header describe the same moment. Read to "now", a busy torrent box left 14.7 GB
      // "not placed" for the minutes before the next bucket (UU-C-044).
      dayClosed
        ? readClosedDayTraffic(start, end)
        : fetchTotal(start, openTo),
      unifi.getTrafficFlows({ startMs: flowFrom, endMs: fetchTo }).then((rows) => rows.map(toCachedFlow)),
    ]);
    // A closed day is read whole and replaces whatever partial traffic we had; an
    // open day accumulates. See readClosedDayTraffic for why.
    const { traffic, trafficBase, trafficTo } = dayClosed
      ? { traffic: keepLargerDay(cur.traffic, trafficRows), trafficBase: null, trafficTo: 0 }
      : openTotal(cur, trafficRows, now, openTo);
    // Whole-day pass: a bare-IP flow borrows a name from another flow in the same day
    // where UniFi resolved that address. Run after the merge so the table is complete.
    // Always merge flows, even on a full refetch. UniFi drops flow history days before
    // it drops DPI traffic — a full replace of 2026-09-15 turned 36k flows into 7k from
    // the last three hours of that day and emptied the timeline. Traffic for a closed
    // day still replaces (the whole-day read is the accurate total).
    // An open day that already has flows only gets the new ones appended (UU-C-166): the
    // whole-day pass (read everything, merge, rename, rewrite) froze the server for seconds on
    // every update. A closing day, a full refetch or a classifier change still take it, so the
    // day ends up exactly as a whole-day pass would leave it (bare IPs named from the whole day).
    const incremental = !full && !dayClosed && cur.flowCount > 0 && Number(cur.classifierVersion || 0) === CLASSIFIER_VERSION;
    let curFlows = [];
    let flows = null;
    let flowCount;
    if (incremental) {
      const fresh = clampFlows(flowDelta, start, end);
      const since = fresh.reduce((m, f) => Math.min(m, Number(f.t) || m), Infinity);
      const known = fresh.length ? flowstore.flowKeysSince(dayKey, since - OVERLAP_MS) : new Set();
      const add = fresh.filter((f) => !known.has(flowId(f)));
      const nameRows = add.length ? flowstore.namedAddresses(dayKey).map((domain) => ({ domain })) : [];
      const named = nameBareIpFlows(nameRows.concat(add)).slice(nameRows.length);
      flowCount = add.length ? flowstore.appendDay(dayKey, named, CLASSIFIER_VERSION) : cur.flowCount;
    } else {
      curFlows = cur.flowCount ? flowstore.readDay(dayKey) : [];
      flows = nameBareIpFlows(clampFlows(mergeFlows(curFlows, flowDelta), start, end));
      flowstore.writeDay(dayKey, flows, CLASSIFIER_VERSION);
      flowCount = flows.length;
    }
    const entry = {
      dayKey,
      start,
      end,
      traffic,
      trafficBase,
      trafficTo,
      trafficRead: TRAFFIC_READ,
      flowCount,
      buckets: cur.buckets || [],
      bucketSpans: cur.bucketSpans || [],
      hourlyRead: Number(cur.hourlyRead) || 0,
      fineSpans: cur.fineSpans || [],
      bucketVersion: cur.bucketVersion || 0,
      coveredThrough: fetchTo,
      fetchedAt: Date.now(),
      classifierVersion: CLASSIFIER_VERSION,
      // Records that the closed-day whole-day traffic read has happened, so an
      // honestly-empty day is not retried on every warm.
      closedTrafficRead: dayClosed || Boolean(cur.closedTrafficRead),
      warming: false,
      pending: null,
    };
    // The total just changed; the buckets must not claim more than it.
    fitBucketsToTotals(entry);
    days.set(dayKey, entry);
    persistDay(entry);
    console.log(
      `cache ${full ? "full" : incremental ? "append" : "delta"} ${dayKey} +${flowDelta.length} flows now=${flowCount}` +
        (full && curFlows.length > flowDelta.length
          ? ` (kept ${curFlows.length - flowDelta.length} flows UniFi no longer returned)`
          : "")
    );
    return entry;
  })();

  days.set(dayKey, { ...cur, start, end, warming: true, pending });
  try {
    return await pending;
  } catch (err) {
    lastError = err.message;
    logError("cache loadDay", err, { dayKey });
    days.set(dayKey, { ...cur, warming: false, pending: null });
    throw err;
  }
}

// jobs: [{ dayKey, start, end }] — whole local days, oldest first.
export async function warm(jobs, { mode = "delta" } = {}) {
  if (mode !== "full" && warmup?.pending) return warmup.pending;
  const pending = (async () => {
    for (const job of jobs) {
      try {
        const before = days.get(job.dayKey)?.fetchedAt;
        await loadDay(job.dayKey, job.start, job.end, { mode });
        const entry = days.get(job.dayKey);
        // A finished day costs nothing; saying "ready" for it on every update read as a rebuild.
        if (entry?.fetchedAt === before) continue;
        console.log(
          `cache ready ${job.dayKey} traffic=${entry?.traffic.length || 0} flows=${entry?.flowCount || 0}`
        );
      } catch (err) {
        lastError = err.message;
        logError("cache warm", err, { dayKey: job.dayKey });
      }
    }
  })();
  warmup = { pending, done: false };
  try {
    await pending;
    // After the days exist, so every bucket has a day file to land in. 5-minute detail
    // first: the hourly history only fills the hours it does not cover.
    await refreshBuckets({ full: mode === "full" });
    for (const job of jobs) await readHourlyHistory(job.dayKey, { full: mode === "full" });
  } finally {
    warmup = { pending: null, done: true };
  }
}

function mergeSpans(spans) {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// Never let a day's buckets claim more than its total for any device+app. DPI keeps
// re-labelling traffic after the fact, so rows fetched in an earlier run can exceed the
// current figure (an Echo Show's SSL/TLS: 31.8 MB of rows against 29.6 MB). Scaling the
// key's rows down keeps chart <= header; any shortfall is the honest "not placed" part.
function fitBucketsToTotals(entry) {
  const total = new Map();
  for (const c of entry.traffic || []) {
    for (const u of c.usage) total.set(`${c.client.mac}|${u.catId}|${u.appId}`, u.totalBytes || u.bytesRx + u.bytesTx);
  }
  const have = new Map();
  for (const r of entry.buckets || []) {
    const k = `${r[1]}|${r[3]}|${r[2]}`;
    have.set(k, (have.get(k) || 0) + r[4] + r[5]);
  }
  const factor = new Map();
  for (const [k, h] of have) {
    const t = total.get(k) || 0;
    if (h > t) factor.set(k, h > 0 ? t / h : 0);
  }
  if (!factor.size) return;
  entry.buckets = (entry.buckets || [])
    .map((r) => {
      const f = factor.get(`${r[1]}|${r[3]}|${r[2]}`);
      if (f == null) return r;
      const y = [...r];
      y[4] = Math.floor(r[4] * f);
      y[5] = Math.floor(r[5] * f);
      y[6] = Math.floor(r[6] * f);
      return y;
    })
    .filter((r) => r[4] + r[5] > 0);
}

// A finished day only ever gains: re-reading it can add the midnight hour the old reads
// missed, but UniFi also ages days out, and near its retention edge a re-read returns
// less. On 2026-09-22 a re-read of Sep 15 came back 31.9 GB against 43.1 GB stored —
// the same shape as the flow wipe in UU-F-039. Keep whichever total is larger.
// UniFi's own traffic counters can start over mid-day: Network 11 clears its statistics history
// on the upgrade (UU-C-229), and the day's whole-day re-read then returned almost nothing,
// replacing 57.9 GB with 0.0 GB. For the open day, a re-read that comes back far below what the
// last read gave means UniFi reset: what NetLens had becomes the day's base, and UniFi's new
// counting is added on top of it until midnight. A read that climbs straight back within 30
// minutes was a glitch, not a reset, and drops the base again. An empty read keeps what we had.
// `to` is where the read ends. The first update after midnight reads up to now and then again only
// up to the last finished 5 minutes: less than half is no reset there, but a shorter stretch
// (UU-F-224). Such a read is left alone; the next one that reaches as far decides.
const RESET_RATIO = 0.5;
const RESET_MIN_BYTES = 100e6;
const GLITCH_MS = 30 * 60 * 1000;
export function openDayTraffic(dayKey, cur, fresh, now = Date.now(), to = 0) {
  const reached = Number(cur.trafficTo) || 0;
  const base = cur.trafficBase || null;
  const had = trafficTotal(cur.traffic);
  const got = trafficTotal(fresh);
  if (!got && had) return { traffic: cur.traffic, trafficBase: base, trafficTo: reached };
  // What UniFi itself reported last time: the whole day, or only its part since a reset.
  const lastFresh = base ? had - trafficTotal(base.rows) : had;
  if (base && now - base.at < GLITCH_MS && got >= trafficTotal(base.rows) * 0.9) {
    console.warn(`cache ${dayKey}: UniFi's traffic is back to ${got} bytes; the earlier drop was a glitch`);
    return { traffic: fresh, trafficBase: null, trafficTo: to };
  }
  const less = got < lastFresh * RESET_RATIO;
  if (less && to && to < reached) return { traffic: cur.traffic, trafficBase: base, trafficTo: reached };
  if (lastFresh >= RESET_MIN_BYTES && less) {
    activity.note("unifi", `UniFi's usage counters started again from zero on ${dayKey}. NetLens keeps what it had and adds to it.`, { level: "warn" });
    console.warn(`cache ${dayKey}: UniFi's traffic fell from ${lastFresh} to ${got} bytes: its counters reset; keeping ${had} bytes and adding to them`);
    const next = { at: now, rows: cur.traffic };
    return { traffic: addTraffic(next.rows, fresh), trafficBase: next, trafficTo: to };
  }
  return base ? { traffic: addTraffic(base.rows, fresh), trafficBase: base, trafficTo: to } : { traffic: fresh, trafficBase: null, trafficTo: to };
}

function keepLargerDay(stored, fresh) {
  return trafficTotal(fresh) >= trafficTotal(stored) ? fresh : stored;
}

function bucketsThrough() {
  let latest = 0;
  for (const entry of days.values()) {
    for (const [, b] of entry.bucketSpans || []) if (b > latest) latest = b;
  }
  return latest;
}

// Bring the 5-minute DPI buckets up to now. UniFi only keeps them for about a day, so
// this runs on every warm and every snapshot; a gap longer than BUCKET_REACH_MS (the app
// closed for more than a day) cannot be recovered and stays an explicit gap.
let bucketRefresh = null;

// Forgets a day's 5-minute rows that were read by the wrong window rules. The hours come back from
// readHourlyHistory once the day is over.
function dropFineRows(entry) {
  entry.buckets = (entry.buckets || []).filter((r) => r[7]);
  entry.bucketSpans = [];
  entry.fineSpans = [];
}
export async function refreshBuckets({ full = false } = {}) {
  if (bucketRefresh) return bucketRefresh;
  bucketRefresh = (async () => {
    const now = Date.now();
    const reach = now - BUCKET_REACH_MS;
    // Re-read the last half hour on every refresh and replace it. UniFi is still adding
    // to the newest buckets when they are first read; starting the next read after them
    // lost those late bytes at every 5-minute seam — 14% of a busy torrent box's day
    // (134.6 GB of buckets against a 156.4 GB total; one fresh pass matched exactly).
    const stale = [...days.values()].some(
      (e) => e.end > reach && (e.buckets || []).length && Number(e.bucketVersion || 0) < BUCKET_VERSION
    );
    const from = full || stale ? reach : Math.max(reach, bucketsThrough() - BUCKET_SETTLE_MS);
    const { rows, from: f, to, exact } = await fetchBuckets(from, now);
    if (!(to > f)) return { rows: 0 };
    const touched = new Set();
    for (const entry of days.values()) {
      const a = Math.max(entry.start, f);
      const b = Math.min(entry.end, to);
      if (!(b > a) || !entry.fetchedAt) continue;
      if (exact && Number(entry.bucketVersion || 0) < BUCKET_VERSION) dropFineRows(entry);
      const mine = rows.filter((r) => r[0] >= a && r[0] < b);
      // Replace, never add, inside the span just read: a full refresh must not double.
      const kept = (entry.buckets || []).filter((r) => r[0] < a || r[0] >= b);
      entry.buckets = kept.concat(mine).sort((x, y) => x[0] - y[0]);
      entry.bucketSpans = mergeSpans([...(entry.bucketSpans || []), [a, b]]);
      entry.fineSpans = mergeSpans([...(entry.fineSpans || []), [a, b]]);
      entry.bucketVersion = BUCKET_VERSION;
      touched.add(entry);
    }
    // An open day's total must describe the same instant as its buckets, or the chart
    // runs ahead of the header: a speed test after startup put 4.95 GB in the chart
    // under a 2.99 GB header. Re-read it up to exactly `to`.
    for (const entry of touched) {
      if (entry.end <= to) continue;
      const traffic = await fetchTotal(entry.start, to);
      if (traffic.length) {
        Object.assign(entry, openTotal(entry, traffic, now, to), { trafficRead: TRAFFIC_READ });
        entry.coveredThrough = Math.max(entry.coveredThrough || 0, to);
      }
    }
    for (const entry of touched) {
      fitBucketsToTotals(entry);
      persistDay(entry);
    }
    console.log(`buckets ${full ? "full" : "delta"} +${rows.length} rows ${local(f)} to ${local(to)} days=${touched.size}`);
    return { rows: rows.length };
  })();
  try {
    return await bucketRefresh;
  } catch (err) {
    lastError = err.message;
    logError("cache refreshBuckets", err);
    return { rows: 0, error: err.message };
  } finally {
    bucketRefresh = null;
  }
}

// Hourly detail and the correct total for a finished day, once. A closed day does not
// change, so this is read a single time per day (or again on "Refetch everything").
// Bumped when the history read changes, so days already read the old way are read once
// more. 2 = anchored 12 h back, recovering the early-morning hours (UU-F-048). 3 = by Network 11's
// window rules, putting 13:00-19:00 back (UU-F-160).
const HOURLY_VERSION = 3;

export async function readHourlyHistory(dayKey, { full = false } = {}) {
  const entry = days.get(dayKey);
  if (!entry?.fetchedAt || entry.end > Date.now()) return;
  if (Number(entry.hourlyRead) >= HOURLY_VERSION && !full) return;
  try {
    const { rows, blockEnd, traffic, aged, exact, withHourBefore } = await fetchHourly(entry.start, entry.end);
    if (!traffic.length || aged) {
      // UniFi no longer has this day, or no longer hour by hour; keep what we stored.
      entry.hourlyRead = HOURLY_VERSION;
      persistDay(entry);
      return;
    }
    if (exact && Number(entry.bucketVersion || 0) < BUCKET_VERSION) dropFineRows(entry);
    entry.bucketVersion = BUCKET_VERSION;
    const fine = (entry.buckets || []).filter((r) => !r[7]);
    const fineSpans = entry.fineSpans || [];
    // The hourly read of a finished day is final. 5-minute rows fetched earlier can
    // disagree with it where DPI re-labelled traffic since (Apple.com on one iPad: 3.0 MB
    // of 5-minute rows against a final 2.2 MB). So per hour and device+app, the 5-minute
    // rows are fitted to the hourly figure: topped up with a remainder row, or scaled
    // down. The day's rows then sum to its total exactly.
    const hk = (t, mac, cat, app) => `${Math.floor(t / HOUR_MS) * HOUR_MS}|${mac}|${cat}|${app}`;
    const fineBy = new Map();
    for (const r of fine) {
      const k = hk(r[0], r[1], r[3], r[2]);
      const list = fineBy.get(k);
      if (list) list.push(r);
      else fineBy.set(k, [r]);
    }
    const out = [];
    const seen = new Set();
    for (const r of rows) {
      const k = hk(r[0], r[1], r[3], r[2]);
      seen.add(k);
      const list = fineBy.get(k);
      const want = r[4] + r[5];
      if (!list) {
        out.push(r);
        continue;
      }
      const have = list.reduce((n, x) => n + x[4] + x[5], 0);
      if (have <= want) {
        for (const x of list) out.push(x);
        const rx = Math.max(0, r[4] - list.reduce((n, x) => n + x[4], 0));
        const tx = Math.max(0, want - have - rx);
        if (want - have > 0) out.push([r[0], r[1], r[2], r[3], rx, tx, 0, HOUR_MS]);
      } else {
        const f = want / have;
        for (const x of list) {
          const y = [...x];
          y[4] = Math.round(x[4] * f);
          y[5] = Math.round(x[5] * f);
          y[6] = Math.round(x[6] * f);
          if (y[4] + y[5] > 0) out.push(y);
        }
      }
    }
    // 5-minute rows the final read no longer has at all: after the early block that
    // means DPI moved them elsewhere, so they go; inside the block there is no hourly
    // figure to check against, so they stay.
    for (const [k, list] of fineBy) {
      if (seen.has(k)) continue;
      if (list[0][0] < blockEnd) for (const x of list) out.push(x);
    }
    const hourly = out.filter((r) => r[7]);
    const kept = finishedTotal(entry.traffic, traffic, withHourBefore);
    if (kept !== traffic) {
      console.warn(
        `hourly ${dayKey}: UniFi now reports ${trafficTotal(traffic)} bytes, stored ${trafficTotal(entry.traffic)}; keeping the stored total`
      );
    }
    entry.traffic = kept;
    entry.closedTrafficRead = true;
    // When UniFi is ageing the day out, its oldest hours are already gone: claim detail
    // only from the first hour it still has, so the missing part reads as "not placed"
    // rather than as a quiet morning.
    const detailFrom = kept !== traffic && rows.length ? Math.min(...rows.map((r) => r[0])) : blockEnd;
    entry.buckets = out.sort((x, y) => x[0] - y[0]);
    entry.bucketSpans = mergeSpans([...fineSpans, [detailFrom, entry.end]]);
    entry.hourlyRead = HOURLY_VERSION;
    fitBucketsToTotals(entry);
    persistDay(entry);
    console.log(`hourly ${dayKey} +${hourly.length} rows`);
  } catch (err) {
    lastError = err.message;
    logError("cache readHourlyHistory", err, { dayKey });
  }
}

// Days read by the wrong rules on Network 11 that UniFi no longer has hour by hour (UU-F-164): put
// right from what they still hold (server/regroup.js). Once per start; a day done is not matched
// again. `reach`: days that end after it can still be read properly, so they are left to
// readHourlyHistory unless it found them aged. Returns the days changed.
let regrouped = false;
function dropOldBackup(now) {
  const dir = path.join(databaseDir, "cache-before-regroup");
  try {
    if (fs.existsSync(dir) && now - fs.statSync(dir).mtimeMs > 60 * 86400e3) fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    logError("cache dropOldBackup", err);
  }
}
export async function regroupOldDays(reach) {
  if (regrouped || VIEW_WORKER) return [];
  const now = Date.now();
  dropOldBackup(now);
  const damaged = [...days.values()].filter((e) => e.fetchedAt && e.end <= now && (e.end <= reach || Number(e.hourlyRead) >= HOURLY_VERSION) && isLumped(e)).sort((a, b) => a.start - b.start);
  if (damaged.length) {
    const blocks = await fetchBlocks(damaged[0].start, damaged[damaged.length - 1].end + 8 * HOUR_MS);
    const byStart = new Map([...days.values()].map((e) => [e.start, e]));
    for (const e of damaged) byStart.set(e.start, { ...e, buckets: fixMorning(e, blocks) });
    // The files as they were, for 60 days: this rewrites history UniFi can't give again.
    const backup = path.join(databaseDir, "cache-before-regroup");
    fs.mkdirSync(backup, { recursive: true });
    for (const entry of damaged) {
      if (fs.existsSync(dayFile(entry.dayKey))) fs.copyFileSync(dayFile(entry.dayKey), path.join(backup, path.basename(dayFile(entry.dayKey))));
      const was = trafficTotal(entry.traffic);
      Object.assign(entry, regroup(byStart.get(entry.start), { next: byStart.get(entry.end) || null, blocks }), { fineSpans: [], hourlyRead: HOURLY_VERSION, bucketVersion: BUCKET_VERSION });
      persistDay(entry);
      activity.note("history", `Usage of ${entry.dayKey} corrected: it had been misread from Network 11 (${(was / 1e9).toFixed(1)} to ${(trafficTotal(entry.traffic) / 1e9).toFixed(1)} GB).`);
      console.log(`regrouped ${entry.dayKey}: ${(was / 1e9).toFixed(1)} -> ${(trafficTotal(entry.traffic) / 1e9).toFixed(1)} GB`);
    }
  }
  regrouped = true;
  return damaged;
}

// Resolves when no warm or bucket refresh is running (UU-C-142), for a clean shutdown.
export function idle() {
  return Promise.all([warmup?.pending, bucketRefresh].filter(Boolean).map((p) => Promise.resolve(p).catch(() => {})));
}
