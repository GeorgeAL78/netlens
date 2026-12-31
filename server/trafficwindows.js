// How UniFi's `traffic` endpoint answers a time window, and reads that are right on each version
// (UU-C-320). The rules changed between Network 10 and 11, both measured on a live console.
//
// Network 10 (UU-C-043/044): a window's start is rounded UP to the next hour, so one starting
// exactly at midnight drops 00:00-01:00, and short windows on the hour come back empty. A day is
// read from midnight - 1 ms; its hours are differences of cumulative windows from 12 h earlier.
//
// Network 11 (measured on 11.1.65):
//   * A start inside an hour is rounded DOWN: midnight - 1 ms brings in all of 23:00-24:00 of the
//     day before (64 GB too many on 2026-12-24).
//   * A window on the hour is exact, and hours add up to their day to the byte.
//   * A window longer than an hour is answered in whole hours, its end rounded UP: midnight to
//     14:05 holds all of 14:00-15:00 so far. Up to an hour it is answered in 5-minute steps, and
//     those add up to the hour.
//   * A window longer than 24 h is answered in 8-hour blocks, so the old cumulative reads put
//     13:00-19:00 of every finished day into other hours.
//   * Single hours last 7 whole days; an older hour returns its whole 8-hour block.
//
// `get(from, to)` returns unifi.getTraffic rows. It is a parameter so the tests can stand in for
// a console.
export const HOUR_MS = 60 * 60 * 1000;
export const BUCKET_MS = 5 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const LEAD_IN_MS = 12 * HOUR_MS;

// Adds usage rows per device and app, on copies.
export function addTraffic(...lists) {
  const byMac = new Map();
  for (const rows of lists) {
    for (const c of rows || []) {
      const mac = c.client?.mac;
      const cur = byMac.get(mac) || { client: c.client, usage: new Map() };
      for (const u of c.usage || []) {
        const k = `${u.appId}|${u.catId}`;
        const x = cur.usage.get(k) || { ...u, bytesRx: 0, bytesTx: 0, totalBytes: 0, activitySeconds: 0 };
        x.bytesRx += u.bytesRx || 0;
        x.bytesTx += u.bytesTx || 0;
        x.totalBytes += u.totalBytes || (u.bytesRx || 0) + (u.bytesTx || 0);
        x.activitySeconds += u.activitySeconds || 0;
        cur.usage.set(k, x);
      }
      byMac.set(mac, cur);
    }
  }
  return [...byMac.values()].map((c) => ({ client: c.client, usage: [...c.usage.values()] }));
}

export function trafficTotal(rows) {
  let n = 0;
  for (const c of rows || []) for (const u of c.usage) n += u.totalBytes || u.bytesRx + u.bytesTx;
  return n;
}

// The total for [start, to), `start` being a local midnight. On Network 11 the whole hours and the
// running hour are read apart, and so are the two parts of a 25-hour autumn day.
export async function readTotal(get, exact, start, to) {
  if (!exact) return get(start - 1, to);
  // Callers end a finished day a second early, for Network 10.
  const hour = Math.floor((to + 1000) / HOUR_MS) * HOUR_MS;
  const parts = [];
  for (let from = start; from < hour; from += DAY_MS) parts.push(await get(from, Math.min(hour, from + DAY_MS)));
  if (to > hour) parts.push(await get(Math.max(start, hour), to));
  return parts.length === 1 ? parts[0] : addTraffic(...parts);
}

// 5-minute rows [bucketStart, mac, appId, catId, rx, tx, activitySeconds] on Network 11: each
// slice is asked for on its own.
export async function readSlices(get, from, to) {
  const rows = [];
  for (let t = from; t < to; t += BUCKET_MS) {
    for (const c of readCumulative(await get(t, t + BUCKET_MS)).values()) if (c.rx + c.tx > 0) rows.push([t, c.mac, c.appId, c.catId, c.rx, c.tx, c.act]);
  }
  return rows;
}

export function readCumulative(rows) {
  const out = new Map();
  for (const c of rows) {
    const mac = c.client.mac;
    for (const u of c.usage) {
      out.set(`${mac}|${u.catId}|${u.appId}`, { mac, appId: u.appId, catId: u.catId, rx: u.bytesRx, tx: u.bytesTx, act: u.activitySeconds });
    }
  }
  return out;
}

// A finished day's hourly rows [hourStart, mac, appId, catId, rx, tx, activitySeconds, HOUR_MS] and
// its total. `aged`: UniFi no longer has single hours for this day, so nothing here may be used.
export async function readHours(get, exact, dayStart, dayEnd) {
  const rows = [];
  if (exact) {
    const reads = [];
    for (let t = dayStart; t < dayEnd; t += HOUR_MS) {
      const got = await get(t, t + HOUR_MS);
      reads.push(got);
      for (const c of readCumulative(got).values()) {
        if (c.rx + c.tx > 0) rows.push([t, c.mac, c.appId, c.catId, c.rx, c.tx, c.act, HOUR_MS]);
      }
    }
    const traffic = addTraffic(...reads);
    // An hour of an aged day answers with its whole 8-hour block, so the hours add up to several
    // times the day.
    const day = trafficTotal(await readTotal(get, true, dayStart, dayEnd));
    const aged = Math.abs(trafficTotal(traffic) - day) > Math.max(50e6, day * 0.02);
    return { rows, blockEnd: dayStart, traffic, aged };
  }
  const anchor = dayStart - LEAD_IN_MS - 1;
  let prev = readCumulative(await get(anchor, dayStart - 1));
  for (let t = dayStart + HOUR_MS; t <= dayEnd; t += HOUR_MS) {
    const cur = readCumulative(await get(anchor, t - 1));
    for (const [k, c] of cur) {
      const p = prev.get(k);
      const rx = Math.max(0, c.rx - (p?.rx || 0));
      const tx = Math.max(0, c.tx - (p?.tx || 0));
      if (rx + tx <= 0) continue;
      rows.push([t - HOUR_MS, c.mac, c.appId, c.catId, rx, tx, Math.max(0, c.act - (p?.act || 0)), HOUR_MS]);
    }
    prev = cur;
  }
  return { rows, blockEnd: dayStart, traffic: await get(dayStart - 1, dayEnd - 1), aged: false };
}

// Which finished-day total to keep. A day only ever gains (UniFi ages days out, and its counters
// can start over mid-day), with one exception: a stored total that carries the hour before
// midnight, from the reads made on Network 11 until UU-C-320. `withHourBefore` is that same old
// read made now; a stored total no larger than it is explained by it.
export function finishedTotal(stored, fresh, withHourBefore = null) {
  if (trafficTotal(fresh) >= trafficTotal(stored)) return fresh;
  if (withHourBefore && trafficTotal(fresh) > 0 && trafficTotal(stored) <= trafficTotal(withHourBefore) * 1.005) return fresh;
  return stored;
}
