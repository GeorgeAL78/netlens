// Is the internet line really up (UU-C-335)? UniFi can go on saying "ok" while nothing gets
// through: on 2026-12-24 it did for 16 hours, with every ping answer, download and upload at 0.
// Pure (no database), so tests/line.test.mjs can check it.
import { watched } from "./pace.js";

const QUIET = 12500; // bytes/s (0.1 Mbps): what a line without internet still shows

export const lineOk = (w) => !w?.status || w.status === "ok";

// Rows oldest first, with `rx` / `tx` naming the rate fields. No ping answer and no traffic in two
// updates in a row reads as "down". `pings`: this line has answered pings before; where they are
// blocked the latency is always 0 and says nothing.
export function markSilent(rows, { rx = "rx_rate", tx = "tx_rate", pings = true } = {}) {
  if (!pings) return rows;
  const silent = (w) => w && lineOk(w) && w.latency === 0 && w[rx] != null && w[rx] < QUIET && (w[tx] ?? 0) < QUIET;
  const times = rows.map((w) => w.ts);
  return rows.map((w, i) => {
    if (!silent(w)) return w;
    const pair = [i - 1, i + 1].some((k) => rows[k] && watched(times, Math.max(i, k)) && (silent(rows[k]) || !lineOk(rows[k])));
    return pair ? { ...w, status: "down" } : w;
  });
}

// From the first bad update to the first good one, oldest first; `to` is null while it lasts.
export function outages(rows, now) {
  const out = [];
  let cur = null;
  const minutes = (to) => Math.max(1, Math.round((to - cur.from) / 60e3));
  for (const w of rows) {
    if (!lineOk(w) && !cur) cur = { from: w.ts, status: w.status };
    else if (lineOk(w) && cur) {
      out.push({ ...cur, to: w.ts, minutes: minutes(w.ts) });
      cur = null;
    }
  }
  if (cur) out.push({ ...cur, to: null, minutes: minutes(now) });
  return out;
}

// Was the line down at `ts`? With the update before and after, as NetLens only looks every few minutes.
export const during = (list, ts) => list.some((o) => ts >= o.from - 10 * 60e3 && (o.to == null || ts <= o.to + 10 * 60e3));
