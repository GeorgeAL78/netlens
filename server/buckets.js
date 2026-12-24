import * as unifi from "./unifi.js";
import { BLOCK_MS } from "./regroup.js";
import { BUCKET_MS, HOUR_MS, readCumulative, readHours, readSlices, readTotal } from "./trafficwindows.js";

// Five-minute DPI buckets: how much each device sent to each app, and when.
//
// This is what the hourly chart, the session list and the Apps table all share, so the
// numbers on one screen come from one source. Before this, the chart and sessions were
// rebuilt from flow records matched to the DPI app by name, and 83% of device/app/day
// selections drew an empty chart (UU-C-043).
//
// Three measured facts about UniFi's `traffic` endpoint shape this (Network 10.6.106):
//   * It keeps 5-minute DPI buckets for about a day. A one-hour window 25 h back returns
//     nothing; older days exist only as daily totals.
//   * It drops whatever sits on a window edge. 09:54-10:06 held 413 MB of App Store
//     download, yet neither 09:00-10:00 nor 10:00-11:00 contained it, and hour windows
//     starting exactly on the hour came back empty. Adjacent windows therefore do NOT
//     add up.
//   * Cumulative windows from one fixed anchor do. Differencing F(anchor, t) at 5-minute
//     steps reproduced the day total to the byte (513.4 MB, 134.82 GB) and put the
//     download at 10:00-10:05, matching its flow records.
export { BUCKET_MS };
// Stay inside UniFi's ~24 h of 5-minute data, with margin for a slow fetch.
export const BUCKET_REACH_MS = 23 * 60 * 60 * 1000;

// Rows are [bucketStart, mac, appId, catId, bytesRx, bytesTx, activitySeconds, stepMs?];
// stepMs is absent for 5-minute rows and HOUR_MS for hourly history.
export async function fetchBuckets(fromMs, toMs) {
  const from = Math.ceil(fromMs / BUCKET_MS) * BUCKET_MS;
  const to = Math.floor(toMs / BUCKET_MS) * BUCKET_MS;
  if (!(to > from)) return { rows: [], from, to: from };
  if (await exactWindows()) return { rows: await readSlices(unifi.getTraffic, from, to), from, to, exact: true };
  // The rest is Network 10. It rounds a window's start up to the next hour, so the anchor sits
  // just before the hour containing `from`: an anchor inside that hour would silently drop the
  // rest of it from every read. The same anchor for every read cancels out of the differences.
  const anchor = Math.floor(from / (60 * 60 * 1000)) * 60 * 60 * 1000 - 1;
  let prev = readCumulative(await unifi.getTraffic(anchor, from));
  // DPI relabels traffic after the fact (Unknown becomes the real app), so a key's
  // cumulative value can fall: 135 of ~22k differences over 23 h, 2.8 GB. A bar can't be
  // negative, so the shortfall is carried and taken from later buckets of the same key,
  // then from earlier ones if it is still owed at the end — the per-key total stays exact.
  const owed = new Map();
  const byKey = new Map();
  const rows = [];
  for (let t = from + BUCKET_MS; t <= to; t += BUCKET_MS) {
    const cur = readCumulative(await unifi.getTraffic(anchor, t));
    // A key that vanished dropped to zero: DPI moved its bytes to another key, which
    // jumps by the same amount. Keeping the old value counted them twice — 2 GB on one
    // device in a day. The carry below evens it out if the key comes back.
    const ZERO = { rx: 0, tx: 0, act: 0 };
    for (const k of new Set([...cur.keys(), ...prev.keys()])) {
      const c = cur.get(k) || { ...prev.get(k), ...ZERO };
      const p = prev.get(k);
      const o = owed.get(k) || { rx: 0, tx: 0, act: 0 };
      const d = {
        rx: c.rx - (p?.rx || 0) + o.rx,
        tx: c.tx - (p?.tx || 0) + o.tx,
        act: c.act - (p?.act || 0) + o.act,
      };
      owed.set(k, { rx: Math.min(0, d.rx), tx: Math.min(0, d.tx), act: Math.min(0, d.act) });
      const rx = Math.max(0, d.rx);
      const tx = Math.max(0, d.tx);
      const act = Math.max(0, d.act);
      if (rx + tx <= 0) continue;
      const row = [t - BUCKET_MS, c.mac, c.appId, c.catId, rx, tx, act];
      rows.push(row);
      const list = byKey.get(k);
      if (list) list.push(row);
      else byKey.set(k, [row]);
    }
    prev = cur;
  }
  for (const [k, o] of owed) {
    const list = byKey.get(k) || [];
    let rx = -o.rx;
    let tx = -o.tx;
    for (let i = list.length - 1; i >= 0 && (rx > 0 || tx > 0); i -= 1) {
      const take = Math.min(rx, list[i][4]);
      list[i][4] -= take;
      rx -= take;
      const takeTx = Math.min(tx, list[i][5]);
      list[i][5] -= takeTx;
      tx -= takeTx;
    }
  }
  return { rows: rows.filter((r) => r[4] + r[5] > 0), from, to, exact: false };
}

export { HOUR_MS };

// Which window rules the console follows (server/trafficwindows.js). Asked again every hour, so an
// upgrade of UniFi Network is noticed; an error is the caller's, since nothing can be read then.
let rules = null;
async function exactWindows() {
  if (!rules || Date.now() - rules.at > HOUR_MS) rules = { at: Date.now(), exact: (await unifi.getNetworkMajor()) >= 11 };
  return rules.exact;
}

// A day's total from its midnight up to `to`.
export async function fetchTotal(start, to) {
  return readTotal(unifi.getTraffic, await exactWindows(), start, to);
}

// UniFi's own 8-hour blocks per device, from its statistics engine, for [from, to): Map
// "mac|blockStart" -> { rx, tx }. Weeks UniFi still has hour by hour are added up into blocks.
export async function fetchBlocks(from, to) {
  const out = new Map();
  const seen = new Set();
  const WEEK = 7 * 24 * HOUR_MS;
  for (let end = Math.ceil(to / BLOCK_MS) * BLOCK_MS; end > from; end -= WEEK) {
    for (const c of await unifi.getStatsSeries("wanTrafficBySiteByClient", "WEEK", end)) {
      const mac = String(c.clientId || "").toLowerCase();
      for (const p of c.series || []) {
        const t = Number(p.timestamp);
        const id = `${c.siteId}|${mac}|${t}`;
        if (!(t >= end - WEEK && t < end) || seen.has(id)) continue;
        seen.add(id);
        const k = `${mac}|${Math.floor(t / BLOCK_MS) * BLOCK_MS}`;
        const b = out.get(k) || { rx: 0, tx: 0 };
        b.rx += (Number(p.rxApplicationBytes) || 0) + (Number(p.rxOtherBytes) || 0);
        b.tx += (Number(p.txApplicationBytes) || 0) + (Number(p.txOtherBytes) || 0);
        out.set(k, b);
      }
    }
  }
  return out;
}

// Hourly rows and total of a finished day.
export async function fetchHourly(dayStart, dayEnd) {
  const exact = await exactWindows();
  const out = await readHours(unifi.getTraffic, exact, dayStart, dayEnd);
  // What the total read as before UU-C-320, to recognise a stored one that is too high.
  const withHourBefore = exact && !out.aged ? await unifi.getTraffic(dayStart - 1, dayEnd - 1000) : null;
  return { ...out, exact, withHourBefore };
}
