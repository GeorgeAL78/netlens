// "Did it help?" (UU-C-323): a Wi-Fi channel width, channel or transmit power that changed, or a
// radio turned on or off (UU-C-390), seen in
// the access points' own samples, and how the devices that used that radio did before and after. The
// width is a setting (radio_table.ht); an Auto channel or power also moves by itself, so those count
// only when both the old and the new value held for two days (UU-C-363).
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const BANDS = { ng: "2.4 GHz", na: "5 GHz", "6e": "6 GHz" };
const WINDOW_DAYS = 7;
const MIN_AFTER = 2 * DAY; // fewer days say little
const SHOWN_FOR = 14 * DAY;
const MERGE = 6 * HOUR; // two access points changed the same evening are one change
const STEADY = 6 * HOUR;

const FIELDS = {
  on: { steady: STEADY, least: 1 }, // 1 on, 0 off
  width: { steady: STEADY, least: 1 },
  channel: { steady: 2 * DAY, least: 1 },
  power: { steady: 2 * DAY, least: 3 }, // dB: less is not noticed
};
// Whether a radio was on: 1, 0, or null when the access point itself was away. Samples from before
// UU-C-390 don't say `off`; a radio that is off has neither channel nor power.
export function radioOn(x, state) {
  if (state !== 1) return null;
  return (x.off ?? (x.channel == null && x.txPower == null)) ? 0 : 1;
}

export const widthChanges = (rows) => fieldChanges(rows, "width");
// rows: [{ts, mac, radio, width, channel, power}], oldest first. A change counts when the old value
// had held for the field's `steady` and the new one has held since.
// `fresh`: the new value may have come just now.
export function fieldChanges(rows, field, fresh = false) {
  const { steady, least } = FIELDS[field];
  const by = new Map();
  for (const r of rows) {
    const v = r[field];
    if (v == null) continue;
    const k = `${r.mac}|${r.radio}`;
    const runs = by.get(k) || [];
    const last = runs[runs.length - 1];
    if (last && last.v === v) last.to = r.ts;
    else runs.push({ mac: r.mac, radio: r.radio, v, from: r.ts, to: r.ts });
    by.set(k, runs);
  }
  const found = [];
  for (const all of by.values()) {
    const runs = all.filter((x, i) => x.to - x.from >= steady || (fresh && i === all.length - 1));
    const b = runs[runs.length - 1];
    const a = runs[runs.length - 2];
    if (!a || !b || Math.abs(a.v - b.v) < least || b !== all[all.length - 1]) continue;
    found.push({ mac: b.mac, radio: b.radio, field, from: a.v, to: b.v, at: b.from });
  }
  found.sort((x, y) => x.at - y.at);
  const out = [];
  for (const c of found) {
    const same = out.find((o) => o.radio === c.radio && o.from === c.from && o.to === c.to && c.at - o.at <= MERGE);
    if (same) {
      same.aps.push(c.mac);
      same.until = c.at;
    } else out.push({ field, radio: c.radio, from: c.from, to: c.to, at: c.at, until: c.at, aps: [c.mac] });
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

const PAST = {
  on: (c) => (c.to ? "turned on" : "turned off"),
  width: (c) => `${c.to < c.from ? "narrowed" : "widened"} from ${c.from} to ${c.to} MHz`,
  channel: (c) => `moved from channel ${c.from} to ${c.to}`,
  power: (c) => `transmit power ${c.to < c.from ? "lowered" : "raised"} from ${c.from} to ${c.to} dBm`,
};
// What changed on the same radios within one evening is one entry: its effects cannot be told apart.
function together(list) {
  const out = [];
  for (const c of list) {
    const with_ = out.find((o) => o.radio === c.radio && Math.abs(o.at - c.at) <= MERGE && c.aps.every((m) => o.aps.includes(m)));
    if (with_) {
      with_.parts.push(c);
      with_.until = Math.max(with_.until, c.until);
    } else out.push({ ...c, parts: [c] });
  }
  return out;
}

const saying = (nameOf) => {
  const names = (c) => c.aps.map((m) => nameOf(m));
  const said = (c) => `${BANDS[c.radio] || c.radio} ${c.parts.map((p) => `${p.aps.length < c.aps.length ? `${names(p).join(" and ")} ` : ""}${PAST[p.field](p)}`).join(", ")}`;
  return { names, said };
};

// Overview's notes for changes too new to compare (UU-C-391). Only what someone sets: a channel or
// power also moves by itself. `rows`: the last days' radio settings; `compared`: the cards already
// shown, which replace these notes. The cards are worked out hourly, hence the extra hour.
export function newChangeNotes(now, rows, { nameOf, clock, compared = [] }) {
  const { names, said } = saying(nameOf);
  return together(["on", "width"].flatMap((f) => fieldChanges(rows, f, true)))
    .filter((c) => now - c.until < MIN_AFTER + HOUR && !compared.some((o) => o.radio === c.radio && o.at === c.at))
    .map((c) => {
      const left = Math.max(0, c.until + MIN_AFTER - now);
      const wait = left > 1.5 * DAY ? "in about 2 days" : left > 18 * HOUR ? "in about a day" : left > 1.5 * HOUR ? `in about ${Math.round(left / HOUR)} hours` : "soon";
      return {
        id: `radio-${c.radio}-${c.aps[0]}-${c.at}-to${c.parts.map((p) => p.to).join("-")}`, // not ending in the time: hiding it must not hide the next change
        kind: "wifi",
        level: "info",
        ts: c.at,
        title: `${names(c).join(" and ")}: ${said(c)}`,
        text: `First seen at ${clock(c.at)}. If it stays this way, a "Did it help?" comparison of before and after appears here ${wait}.`,
        device: c.aps[0],
      };
    });
}

// deps: { radioSettings(since), usersOf(aps, radio, start, end), stats(start, end, macs), nameOf }
export function recentChanges(now, deps) {
  const out = [];
  const rows = deps.radioSettings(now - 30 * DAY);
  const all = together(["on", "width", "channel", "power"].flatMap((f) => fieldChanges(rows, f)));
  const { names, said } = saying(deps.nameOf);
  for (const c of all) {
    const w = windows(c, now);
    if (!w) continue;
    const toggled = c.parts.find((p) => p.field === "on");
    // A radio just turned on had no devices before: those that use it now are the ones to compare.
    const macs = deps.usersOf(c.aps, c.radio, ...(toggled?.to ? w.after : w.before)).slice(0, 4);
    const before = deps.stats(...w.before, macs);
    const after = deps.stats(...w.after, macs);
    const devices = macs
      .filter((m) => before.get(m)?.minutes >= 300 && after.get(m)?.minutes >= 300)
      .map((m) => ({ mac: m, name: deps.nameOf(m), rows: compare(before.get(m), after.get(m)) }));
    // How busy the channel was, as the radio itself measured it.
    const busy = ([a, b]) => {
      const v = rows.filter((r) => r.radio === c.radio && c.aps.includes(r.mac) && r.ts >= a && r.ts < b && r.util != null).map((r) => r.util);
      return v.length ? Math.round(v.reduce((x, y) => x + y, 0) / v.length) : null;
    };
    // A radio that is off is never busy: that says nothing.
    const [b0, b1] = !toggled && c.parts.some((p) => p.field !== "power") ? [busy(w.before), busy(w.after)] : [null, null];
    const air = b0 != null && b1 != null ? [{ what: "Channel busy", unit: "%", before: b0, after: b1, result: verdict(b0, b1, 5) }] : [];
    if (!devices.length && !air.length && !toggled) continue;
    out.push({
      id: c.field === "width" ? `change-${c.radio}-${c.at}` : `change-${c.field}-${c.radio}-${c.at}-${c.aps[0]}`,
      radio: c.radio,
      title: said(c),
      air,
      // Another change in the days compared: part of the difference may be that one's.
      also: all.filter((o) => o !== c && o.at >= w.before[0] && o.at < w.after[1] && o.aps.some((m) => c.aps.includes(m))).map((o) => ({ title: said(o), on: names(o), at: o.at })),
      on: names(c),
      at: c.at,
      days: w.days,
      devices,
    });
  }
  // A card with nothing to compare comes last.
  const empty = (c) => (c.devices.length || c.air.length ? 0 : 1);
  return out.sort((a, b) => empty(a) - empty(b) || b.at - a.at);
}
