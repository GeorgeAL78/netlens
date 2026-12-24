// "Did it help?" (UU-C-323): a Wi-Fi channel width the owner changed in UniFi, seen in the access
// points' own samples, and how the devices that used that radio did before and after. The width is
// a setting (radio_table.ht), so it never moves by itself the way an Auto channel does.
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const BANDS = { ng: "2.4 GHz", na: "5 GHz", "6e": "6 GHz" };
const WINDOW_DAYS = 7;
const MIN_AFTER = 2 * DAY; // fewer days say little
const SHOWN_FOR = 14 * DAY;
const MERGE = 6 * HOUR; // two access points changed the same evening are one change
const STEADY = 6 * HOUR;

// rows: [{ts, mac, radio, width}], oldest first. A change counts when the old width had held for
// STEADY and the new one has held since.
export function widthChanges(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.width == null) continue;
    const k = `${r.mac}|${r.radio}`;
    const runs = by.get(k) || [];
    const last = runs[runs.length - 1];
    if (last && last.width === r.width) last.to = r.ts;
    else runs.push({ mac: r.mac, radio: r.radio, width: r.width, from: r.ts, to: r.ts });
    by.set(k, runs);
  }
  const found = [];
  for (const all of by.values()) {
    const runs = all.filter((x) => x.to - x.from >= STEADY);
    const b = runs[runs.length - 1];
    const a = runs[runs.length - 2];
    if (!a || !b || a.width === b.width || b !== all[all.length - 1]) continue;
    found.push({ mac: b.mac, radio: b.radio, from: a.width, to: b.width, at: b.from });
  }
  found.sort((x, y) => x.at - y.at);
  const out = [];
  for (const c of found) {
    const same = out.find((o) => o.radio === c.radio && o.from === c.from && o.to === c.to && c.at - o.at <= MERGE);
    if (same) {
      same.aps.push(c.mac);
      same.until = c.at;
    } else out.push({ radio: c.radio, from: c.from, to: c.to, at: c.at, until: c.at, aps: [c.mac] });
  }
  return out;
}

// The equal windows to compare, or null while it is too early or too long ago.
export function windows(change, now) {
  const since = now - change.until;
  if (since < MIN_AFTER || since > SHOWN_FOR) return null;
  const span = Math.min(WINDOW_DAYS * DAY, since);
  return { days: Math.round(span / DAY), before: [change.at - span, change.at], after: [change.until, change.until + span] };
}

const verdict = (a, b, step) => (b <= a - step ? "better" : b >= a + step ? "worse" : "same");
// a, b: {badShare, roams, minutes} of one device before and after.
export function compare(a, b) {
  // Per day of connected time, since a device may have been home less in one of the two.
  const perDay = (x) => (x.minutes ? Math.round(x.roams / (x.minutes / 1440)) : 0);
  const ra = perDay(a);
  const rb = perDay(b);
  return [
    { what: "Very weak signal", unit: "%", before: a.badShare ?? 0, after: b.badShare ?? 0, result: verdict(a.badShare ?? 0, b.badShare ?? 0, 5) },
    { what: "Moves between access points, per day connected", unit: "", before: ra, after: rb, result: verdict(ra, rb, Math.max(3, ra * 0.15)) },
  ];
}

// deps: { radioWidths(since), usersOf(aps, radio, start, end), stats(start, end, macs), nameOf }
export function recentChanges(now, deps) {
  const out = [];
  for (const c of widthChanges(deps.radioWidths(now - 30 * DAY))) {
    const w = windows(c, now);
    if (!w) continue;
    const macs = deps.usersOf(c.aps, c.radio, ...w.before).slice(0, 4);
    const before = deps.stats(...w.before, macs);
    const after = deps.stats(...w.after, macs);
    const devices = macs
      .filter((m) => before.get(m)?.minutes >= 300 && after.get(m)?.minutes >= 300)
      .map((m) => ({ mac: m, name: deps.nameOf(m), rows: compare(before.get(m), after.get(m)) }));
    if (!devices.length) continue;
    out.push({
      id: `change-${c.radio}-${c.at}`,
      title: `${BANDS[c.radio] || c.radio} ${c.to < c.from ? "narrowed" : "widened"} from ${c.from} to ${c.to} MHz`,
      on: c.aps.map((m) => deps.nameOf(m)),
      at: c.at,
      days: w.days,
      devices,
    });
  }
  return out.sort((a, b) => b.at - a.at);
}
