// When a device is on the network (UU-C-394), from the presence log: "online" in UniFi or "lan"
// (answers on the network) is here, "off" is away. No database here, so the tests can use a log.
const MIN = 60e3;
const here = (state) => state !== "off";

// Arrivals and departures. A phone asleep drops off for minutes or an hour: only when it stayed away
// `after` minutes did it leave, and only then is coming back an arrival. `ts` is when that was certain.
export function comings(log, { after = 30, now = Date.now() } = {}) {
  const spells = [];
  for (const r of [...log].sort((a, b) => a.ts - b.ts)) {
    const last = spells[spells.length - 1];
    if (last && last.here === here(r.state)) continue;
    spells.push({ here: here(r.state), from: r.ts });
  }
  const out = [];
  spells.forEach((s, i) => {
    if (s.here) return;
    const back = spells[i + 1]?.from ?? null;
    if ((back ?? now) - s.from < after * MIN) return;
    // The first line of a log is where NetLens began to look, not a departure.
    if (i > 0) out.push({ kind: "left", at: s.from, ts: s.from + after * MIN });
    if (back != null) out.push({ kind: "came", at: back, ts: back, away: back - s.from });
  });
  return out.sort((a, b) => a.ts - b.ts);
}

// How often it was here per weekday (0 = Sunday) and hour, in percent. `polls`: when NetLens looked;
// an hour it never looked at counts for nothing (null). Every week weighs the same.
export function usualHours(log, polls, tz, current = null) {
  const rows = [...log].sort((a, b) => a.ts - b.ts);
  // No change in the log: it has been as it is now since before.
  if (!rows.length && current) rows.push({ ts: current.since, state: current.state });
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz || undefined, weekday: "short", hour: "numeric", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric" });
  const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const slots = new Map(); // quarter of an hour -> { day, dow, hour }
  const slotOf = (ts) => {
    const k = Math.floor(ts / (15 * MIN));
    if (!slots.has(k)) {
      const p = Object.fromEntries(fmt.formatToParts(ts).map((x) => [x.type, x.value]));
      slots.set(k, { day: `${p.year}-${p.month}-${p.day}`, dow: DOW[p.weekday], hour: Number(p.hour) % 24 });
    }
    return slots.get(k);
  };
  const hours = new Map(); // one hour of one day -> { dow, hour, here, n }
  const days = new Set();
  let i = -1;
  for (const ts of [...polls].sort((a, b) => a - b)) {
    while (i + 1 < rows.length && rows[i + 1].ts <= ts) i += 1;
    if (i < 0) continue;
    const s = slotOf(ts);
    const k = `${s.day} ${s.hour}`;
    const h = hours.get(k) || { ...s, here: 0, n: 0 };
    h.n += 1;
    if (here(rows[i].state)) h.here += 1;
    hours.set(k, h);
    days.add(s.day);
  }
  const sum = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => [0, 0]));
  for (const h of hours.values()) {
    sum[h.dow][h.hour][0] += h.here / h.n;
    sum[h.dow][h.hour][1] += 1;
  }
  return { days: days.size, enough: days.size >= 7, week: sum.map((d) => d.map(([a, n]) => (n ? Math.round((a / n) * 100) : null))) };
}
