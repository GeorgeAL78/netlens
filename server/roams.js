// What a device's moves between access points say (UU-C-363). At each move UniFi logs the signal on
// the access point it left and on the one it joined: the only moment both are known for one spot.
// Pure (no database), so tests/roams.test.mjs can check it.
export const BACK_MS = 5 * 60e3; // back on the access point it had just left within this: a bounce
export const WEAK_LEAVE = -75; // dBm: it was struggling when it left
const CLEAR = 8; // dB: a gain one notices
const ENOUGH = 5; // moves, before anything is said about them

export const median = (xs) => {
  const v = xs.filter((x) => x != null).sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
};

// events: {mac, ts, from, via, fromSignal, signal}, oldest first. Returns mac → stats.
export function roamStats(events) {
  const by = new Map();
  for (const e of events) {
    if (!e.from || !e.via || e.from === e.via) continue;
    const s = by.get(e.mac) || { moves: 0, back: 0, known: 0, noGain: 0, stronger: [], ways: new Map(), pairs: new Map(), last: null };
    s.moves += 1;
    if (s.last && s.last.from === e.via && s.last.via === e.from && e.ts - s.last.ts <= BACK_MS) {
      s.back += 1;
      s.lastBack = e.ts;
      const pair = [e.from, e.via].sort().join("|");
      s.pairs.set(pair, (s.pairs.get(pair) || 0) + 1);
    }
    if (e.signal != null && e.fromSignal != null) {
      s.known += 1;
      if (e.signal <= e.fromSignal) s.noGain += 1;
      s.stronger.push(Math.max(e.signal, e.fromSignal));
      if (e.fromSignal <= WEAK_LEAVE) {
        const k = `${e.from}|${e.via}`;
        s.ways.set(k, [...(s.ways.get(k) || []), e.signal - e.fromSignal]);
      }
    }
    s.last = { ts: e.ts, from: e.from, via: e.via };
    by.set(e.mac, s);
  }
  return new Map([...by].map(([mac, s]) => [mac, {
    moves: s.moves, back: s.back, lastBack: s.lastBack ?? null, known: s.known, noGain: s.noGain, stronger: median(s.stronger),
    between: [...s.pairs].sort((a, b) => b[1] - a[1])[0]?.[0].split("|") || null,
    ways: [...s.ways].map(([k, gains]) => ({ from: k.split("|")[0], to: k.split("|")[1], n: gains.length, gain: median(gains) })).sort((a, b) => b.gain - a.gain),
  }]));
}

// A bounce is worth a note at 5 a day (10 at least) making up a good part of its moves.
export const bounces = (s, days) => Boolean(s) && s.back >= Math.max(10, 5 * days) && s.back >= 0.3 * s.moves;

// Does the other access point help this device when it is on a weak signal?
//   better: {from, to, gain, n}   none: {gain, n}   null: too few moves to tell
export function otherAp(s) {
  const ways = (s?.ways || []).filter((w) => w.n >= ENOUGH);
  const best = ways.find((w) => w.gain >= CLEAR);
  if (best) return { better: true, ...best };
  const n = ways.reduce((a, w) => a + w.n, 0);
  return n ? { better: false, gain: Math.max(...ways.map((w) => w.gain)), n } : null;
}

// The hours that hold most (75%) of what is counted, when they are at most 10 in a row: [from, to).
export function busyHours(perHour) {
  const total = perHour.reduce((a, b) => a + b, 0);
  if (!total) return null;
  for (let len = 1; len <= 10; len += 1) {
    let best = null;
    for (let h = 0; h < 24; h += 1) {
      let n = 0;
      for (let i = 0; i < len; i += 1) n += perHour[(h + i) % 24];
      if (n >= 0.75 * total && (!best || n > best.n)) best = { n, from: h, to: (h + len) % 24 };
    }
    if (best) return [best.from, best.to];
  }
  return null;
}

// A device that stays put: on each access point it uses, a signal that hardly moves.
export function staysPut(readings) {
  const sig = readings.filter((r) => r.signal != null);
  if (sig.length < 50) return false;
  const aps = new Map();
  for (const r of sig) aps.set(r.ap, [...(aps.get(r.ap) || []), r.signal]);
  let off = 0;
  for (const v of aps.values()) {
    const mean = v.reduce((a, x) => a + x, 0) / v.length;
    off += v.reduce((a, x) => a + (x - mean) ** 2, 0);
  }
  return Math.sqrt(off / sig.length) <= 4;
}
