// Finished days read by the wrong window rules on Network 11 (UU-F-160), too old to be read again.
// The old reads were cumulative from 12 h before midnight, and UniFi answers a window longer than
// 24 h in 8-hour blocks. So on such a day midnight to noon is right hour by hour, and what follows
// is right only as lumps: noon to the next block edge under 12:00, and the rest under the hour of
// the edge (and 23:00). The day's total also held the last hour of the day before (UU-F-161).
//
// One more thing went wrong: when a lump also held the next day's first hours, the day's rows were
// scaled down to its total, the right morning hours with them. fixMorning() undoes that first,
// for every damaged day, because a lump is worked out from the next day's morning.
//
// regroup() keeps what is right: hourly rows until noon, one long row per lump and device+app
// (its 8th field is the lump's length), and totals added up from those. Checked on 36 days of the
// owner's network against UniFi's own 8-hour blocks: mostly within 3%. Where a device's lump is
// further off, UniFi's block corrects it.
//
// Pure (no database, no UniFi), so tests/regroup.test.mjs can check it.
import { HOUR_MS } from "./trafficwindows.js";

export const BLOCK_MS = 8 * HOUR_MS; // UniFi's blocks start at 00:00, 08:00 and 16:00 UTC
const NOON = 12;

const hourOf = (day, t) => Math.floor((t - day.start) / HOUR_MS);
const hoursIn = (day) => Math.round((day.end - day.start) / HOUR_MS);

// The lumps of a damaged day as [firstHour, endHour].
export function lumps(day) {
  const n = hoursIn(day);
  const edges = [];
  for (let t = Math.ceil(day.start / BLOCK_MS) * BLOCK_MS; t < day.end; t += BLOCK_MS) {
    const h = hourOf(day, t);
    if (h > NOON && h < n) edges.push(h);
  }
  return [NOON, ...edges].map((h, i, all) => [h, all[i + 1] ?? n]);
}

// The pattern only the wrong reads leave: a full morning, then traffic under noon, the block edges
// and the last hour, and nothing in the hours between.
export function isLumped(day) {
  const n = hoursIn(day);
  const perHour = new Array(n).fill(0);
  for (const r of day.buckets || []) {
    if (r[7] > HOUR_MS) return false; // regrouped already
    const h = hourOf(day, r[0]);
    if (h >= 0 && h < n) perHour[h] += r[4] + r[5];
  }
  if (perHour.slice(0, NOON).filter((v) => v > 0).length < NOON - 1 || !(perHour[NOON] > 0)) return false;
  const holds = new Set([...lumps(day).map(([h]) => h), n - 1]);
  // A few bytes left by rounding are not traffic.
  const crumb = Math.min(100e3, perHour[NOON] / 1000);
  return perHour.every((v, h) => h < NOON || holds.has(h) || v < crumb);
}

// A device's morning, scaled back up where UniFi's block inside it shows it was scaled down.
export function fixMorning(day, blocks) {
  const noon = day.start + NOON * HOUR_MS;
  const from = Math.ceil(day.start / BLOCK_MS) * BLOCK_MS;
  if (!blocks || from + BLOCK_MS > noon) return day.buckets;
  const have = new Map();
  for (const r of day.buckets) if (r[0] >= from && r[0] < from + BLOCK_MS) have.set(r[1], (have.get(r[1]) || 0) + r[4] + r[5]);
  const factor = new Map();
  for (const [mac, mine] of have) {
    const b = blocks.get(`${mac}|${from}`);
    const theirs = b ? b.rx + b.tx : 0;
    if (mine > 0 && theirs - mine > Math.max(100e6, 0.1 * theirs)) factor.set(mac, theirs / mine);
  }
  if (!factor.size) return day.buckets;
  return day.buckets.map((r) => {
    const f = r[0] < noon ? factor.get(r[1]) : null;
    if (!f) return r;
    const y = [...r];
    y[4] = Math.round(r[4] * f);
    y[5] = Math.round(r[5] * f);
    return y;
  });
}

// UniFi's figure for a lump of one device: its 8-hour block, less the hours of it that are known
// (this morning's, or the next day's first ones). null when it can't be worked out.
function blockFor(day, next, blocks, mac, [from, to]) {
  const start = Math.floor((day.start + from * HOUR_MS) / BLOCK_MS) * BLOCK_MS;
  const b = blocks?.get(`${mac}|${start}`);
  if (!b) return null;
  const out = { rx: b.rx, tx: b.tx };
  const less = (rows, a, z) => {
    for (const r of rows) if (r[1] === mac && r[0] >= a && r[0] < z) { out.rx -= r[4]; out.tx -= r[5]; }
  };
  less(day.buckets, start, day.start + from * HOUR_MS);
  const blockEnd = start + BLOCK_MS;
  const lumpEnd = day.start + to * HOUR_MS;
  if (blockEnd > lumpEnd) {
    if (!next || next.start !== lumpEnd || !next.buckets?.length) return null;
    less(next.buckets, lumpEnd, blockEnd);
  }
  return { rx: Math.max(0, out.rx), tx: Math.max(0, out.tx) };
}

// `next`: the following day; `blocks`: Map "mac|blockStart" -> { rx, tx }. Returns the day's new
// { buckets, traffic }.
export function regroup(day, { next = null, blocks = null } = {}) {
  const spans = lumps(day);
  const rows = new Map();
  for (const r of day.buckets) {
    const h = hourOf(day, r[0]);
    const span = h < NOON ? [h, h + 1] : spans.find(([a, z]) => h >= a && h < z);
    const t = day.start + span[0] * HOUR_MS;
    const k = `${t}|${r[1]}|${r[3]}|${r[2]}`;
    const cur = rows.get(k) || [t, r[1], r[2], r[3], 0, 0, 0, (span[1] - span[0]) * HOUR_MS];
    cur[4] += r[4];
    cur[5] += r[5];
    cur[6] += r[6] || 0;
    rows.set(k, cur);
  }
  const buckets = [...rows.values()];
  if (blocks) {
    for (const span of spans) {
      const t = day.start + span[0] * HOUR_MS;
      const byMac = new Map();
      for (const r of buckets) if (r[0] === t) byMac.set(r[1], [...(byMac.get(r[1]) || []), r]);
      for (const [mac, list] of byMac) {
        const want = blockFor(day, next, blocks, mac, span);
        if (!want) continue;
        const rx = list.reduce((n, r) => n + r[4], 0);
        const tx = list.reduce((n, r) => n + r[5], 0);
        // Small differences are the two counts' own; only a lump that is clearly off is corrected.
        const off = Math.abs(rx + tx - want.rx - want.tx);
        if (off < 100e6 || off < 0.1 * Math.max(rx + tx, want.rx + want.tx)) continue;
        for (const r of list) {
          r[4] = rx > 0 ? Math.round((r[4] * want.rx) / rx) : 0;
          r[5] = tx > 0 ? Math.round((r[5] * want.tx) / tx) : 0;
        }
      }
    }
  }
  const kept = buckets.filter((r) => r[4] + r[5] > 0).sort((a, b) => a[0] - b[0]);
  const sums = new Map();
  for (const r of kept) {
    const k = `${r[1]}|${r[3]}|${r[2]}`;
    const s = sums.get(k) || { rx: 0, tx: 0 };
    s.rx += r[4];
    s.tx += r[5];
    sums.set(k, s);
  }
  const traffic = (day.traffic || [])
    .map((c) => ({
      ...c,
      usage: c.usage.flatMap((u) => {
        const s = sums.get(`${c.client.mac}|${u.catId}|${u.appId}`);
        if (!s) return []; // only in the hour before midnight
        const was = u.totalBytes || u.bytesRx + u.bytesTx;
        const share = was > 0 ? Math.min(1, (s.rx + s.tx) / was) : 1;
        return [{ ...u, bytesRx: s.rx, bytesTx: s.tx, totalBytes: s.rx + s.tx, activitySeconds: Math.round((u.activitySeconds || 0) * share) }];
      }),
    }))
    .filter((c) => c.usage.length);
  return { buckets: kept, traffic };
}
