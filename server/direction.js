// Which way round connection records count (UU-C-365). UniFi has changed it: records counted from
// the gateway (rx = what the device sent) until November 2026, and from the device since. No version
// or id says which, but UniFi's own usage totals per device have always been right, so each day's
// records are held against them. A moment where the records turned is a "flip"; flowstore.js keeps
// the flips and every reader goes through them.
// Pure: no database, no UniFi.

const MB = 1e6;
const DEVICE_CAP = 500 * MB; // no single device decides a day

// How well a day's connection records agree with usage: 1 all the same way, -1 all reversed.
// `flows`: [{ mac, down, up }]; `usage`: Map(mac -> { down, up }).
export function agreement(flows, usage) {
  let score = 0;
  let weight = 0;
  let devices = 0;
  for (const f of flows) {
    const u = usage.get(f.mac);
    if (!u) continue;
    const a = f.down - f.up;
    const b = u.down - u.up;
    const w = Math.min(Math.abs(a), Math.abs(b), DEVICE_CAP);
    if (w < 5 * MB) continue;
    devices += 1;
    weight += w;
    score += Math.sign(a) * Math.sign(b) * w;
  }
  return { ratio: weight ? score / weight : 0, weight, devices };
}

// "right", "reversed", or null when the day says too little.
export function verdict({ ratio, weight, devices }) {
  if (weight < 50 * MB || devices < 2) return null;
  return ratio >= 0.5 ? "right" : ratio <= -0.5 ? "reversed" : null;
}

// Days in order with their verdicts -> the first day whose records are the other way round from
// there on, or null. One odd day is not enough: the next day that says anything has to agree.
export function turnedFrom(days) {
  const said = days.filter((d) => d.verdict);
  // On a new installation the only day is all there is to go by.
  const i = said.findIndex((d, k) => d.verdict === "reversed" && (said[k + 1]?.verdict === "reversed" || said.length === 1));
  if (i < 0) return null;
  // The change may have come late on a day that still reads right (or says nothing).
  return { day: said[i].day, before: said[i - 1]?.day ?? null };
}

// What each device mostly does with each destination: Map(key -> 1 down, -1 up).
export function habits(rows) {
  const out = new Map();
  for (const r of rows) {
    if (r.down + r.up < 0.2 * MB) continue;
    if (r.down > 5 * r.up) out.set(r.key, 1);
    else if (r.up > 5 * r.down) out.set(r.key, -1);
  }
  return out;
}

// The moment the records turned: connections before it follow the habits, those after go against
// them. null when they don't show a clear turn. Rows: [{ t, key, down, up }], any order.
export function turningPoint(rows, known) {
  const votes = [];
  for (const r of rows) {
    const h = known.get(r.key);
    if (!h || r.down + r.up < 0.05 * MB) continue;
    if (r.down > 3 * r.up) votes.push([r.t, h]);
    else if (r.up > 3 * r.down) votes.push([r.t, -h]);
  }
  votes.sort((a, b) => a[0] - b[0]);
  if (votes.length < 20) return null;
  let after = votes.filter((v) => v[1] < 0).length; // fitting votes with the cut at the very start
  let best = after;
  let at = 0;
  let before = 0;
  votes.forEach((v, i) => {
    if (v[1] > 0) before += 1;
    else after -= 1;
    if (before + after > best) {
      best = before + after;
      at = i + 1;
    }
  });
  if (best / votes.length < 0.8 || at === votes.length) return null;
  // Halfway between the last connection of the old kind and the first of the new.
  return { at: at === 0 ? votes[0][0] : Math.round((votes[at - 1][0] + votes[at][0]) / 2), fit: best / votes.length, votes: votes.length };
}
