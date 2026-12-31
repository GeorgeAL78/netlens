// Rules behind the Overview's notes that are easy to get wrong, kept free of the database so
// tests/rules.test.mjs can check each one (UU-C-322).
const HOUR_MS = 60 * 60 * 1000;

// Bytes a device moved in [from, to). Rows are [t, mac, app, cat, rx, tx, act, step?]: 5 minutes
// unless `step` says otherwise. A row only partly inside counts for that part: an hourly row used
// to count whole, which could make a sleeping PC look busy (UU-F-165).
export function bytesDuring(rows, from, to) {
  let n = 0;
  for (const r of rows) {
    const step = r[7] || 5 * 60 * 1000;
    const inside = Math.min(to, r[0] + step) - Math.max(from, r[0]);
    if (inside > 0) n += (r[4] + r[5]) * Math.min(1, inside / step);
  }
  return n;
}
export const perHour = (rows, from, to) => bytesDuring(rows, from, to) / Math.max(1, (to - from) / HOUR_MS);
// perHour for many stretches at once, in order and not overlapping: one pass over the rows instead of
// one per stretch (UU-C-349). Each sum adds the same rows in the same order.
export function perHourOf(rows, spans) {
  const sums = spans.map(() => 0);
  for (const r of rows) {
    const step = r[7] || 5 * 60 * 1000;
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (spans[mid].to > r[0]) hi = mid;
      else lo = mid + 1;
    }
    for (; lo < spans.length && spans[lo].from < r[0] + step; lo += 1) {
      const inside = Math.min(spans[lo].to, r[0] + step) - Math.max(spans[lo].from, r[0]);
      if (inside > 0) sums[lo] += (r[4] + r[5]) * Math.min(1, inside / step);
    }
  }
  return sums.map((n, i) => n / Math.max(1, (spans[i].to - spans[i].from) / HOUR_MS));
}

// The two ends of a blocked connection. UniFi's System Log names the device at both ends when the
// blocked packet came from outside (UU-F-166); the connection's own record has the outside address.
export function blockedEnds({ logSource, logTarget, detail }) {
  const d = detail || {};
  const source = d.source?.name || logSource || d.source?.ip || null;
  const same = logSource && logSource === logTarget;
  const target = d.destination ? d.destination.name || d.destination.ip || (same ? null : logTarget) : same ? null : logTarget;
  return { source, target: target || null };
}

// Which device a bare local address in the System Log belongs to (UU-F-170). Named only when a
// single known device has that address and was already known at the time; otherwise nobody.
export function addressHolder(clients, ip, ts) {
  if (!ip) return null;
  const held = clients.filter((c) => c.ip === ip);
  return held.length === 1 && !(held[0].firstSeen > ts) ? held[0] : null;
}

// The day that carried most of a long stretch: "busy for 159 hours" hid that nearly all of it
// moved on one day (UU-F-171). `bars` is one total per day; null when no day stands out.
export function peakDay(bars) {
  const total = bars.reduce((n, v) => n + v, 0);
  const max = Math.max(0, ...bars);
  return total > 0 && max >= total / 2 ? { index: bars.indexOf(max), bytes: max } : null;
}

// A blocked packet from outside that came from a server's port to a high port of the device is an
// answer to a connection the device opened, not somebody trying to get in.
export function isAnswer(detail) {
  return Boolean(detail?.inbound && detail.destination?.port > 0 && detail.destination.port < 1024);
}
