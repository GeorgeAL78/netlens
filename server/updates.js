// When NetLens read UniFi, and how long each reading stands for (UU-C-358). Kept in memory: a
// request only asks for readings newer than the last one it knows, and all are read again hourly
// (an import or the 90-day clean-up can change older ones).
import * as db from "./db.js";
import { lasted, paceAt } from "./pace.js";

let times = [];
let ms = [];
let index = new Map();
let readAt = 0;

function load() {
  const full = Date.now() - readAt > 3600e3;
  const more = db.updateTimes(full || !times.length ? 0 : times[times.length - 1]);
  if (full) readAt = Date.now();
  else if (!more.length) return;
  times = full ? more : times.concat(more);
  ms = lasted(times);
  index = new Map(times.map((t, i) => [t, i]));
}

// The last reading at or before `ts` (the first one when there is none).
function near(ts) {
  let [lo, hi] = [0, times.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= ts) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

// The usual time between readings around `ts`, in ms.
export function pace(ts = Date.now()) {
  load();
  return paceAt(times, near(ts));
}

// `least`, or longer when readings are further apart than that: how old one may be and still count.
// For now, also the interval just set: a longer one takes a few readings to show in the pace (UU-C-361).
export function within(least, ts) {
  const usual = pace(ts);
  const set = ts >= (times[times.length - 1] ?? 0) ? db.clampMinutes(db.getSetting("snapshot_minutes", process.env.SNAPSHOT_MINUTES || 5)) * 60e3 : 0;
  return Math.max(least, usual * 1.5, set * 1.5);
}

// Minutes one reading stands for: a function of its time, for going through many.
export function minutesOf() {
  load();
  return (ts) => (index.has(ts) ? ms[index.get(ts)] : paceAt(times, near(ts))) / 60e3;
}

// The same on average over a period, for readings the database has already counted.
export function meanMinutes(start, end) {
  load();
  let sum = 0;
  let n = 0;
  for (let i = near(start); i < times.length && times[i] < end; i += 1) {
    if (times[i] < start) continue;
    sum += ms[i];
    n += 1;
  }
  return (n ? sum / n : pace(end)) / 60e3;
}
