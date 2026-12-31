// NetLens checks its own hours (UU-C-329). UniFi counts traffic twice: the figures NetLens reads
// (its app traffic) and its statistics engine. After Network 11 changed how it answers a time
// window, every afternoon was filed under the wrong hour for six weeks and nothing noticed
// (UU-F-160). Comparing the two hour by hour shows that the next day.
//
// Pure (no database, no UniFi), so tests/selfcheck.test.mjs can check it.
import { HOUR_MS, trafficTotal } from "./trafficwindows.js";

// The two counts differ a little by themselves: an hour is off only by over 1 GB and a third.
const HOUR_MIN = 1e9;
const HOUR_SHARE = 1 / 3;
const DAY_MIN = 3e9;
const DAY_SHARE = 0.1;
// UniFi keeps adding to an hour for a while after it ends.
const SETTLE_MS = 45 * 60 * 1000;

const apart = (a, b, min, share) => Math.abs(a - b) > Math.max(min, share * Math.max(a, b));

// `engine`: Map hourStart -> bytes of the whole network. Returns null when there is nothing to
// compare, else { total, unifi, hours: [{ t, netlens, unifi }] } with the hours that are off.
//
// `known`: Map mac -> when UniFi first saw it, `macs`: the devices UniFi counted. Removing a device
// in UniFi deletes its past from UniFi's count, while NetLens keeps it (UU-F-220): what such a
// device used before UniFi knew it (again) is left out here.
export function checkDay(day, engine, now, { known = null, macs = null } = {}) {
  const forgotten = (mac, t) => {
    if (!known?.size) return false;
    if (known.has(mac)) return t + HOUR_MS <= (known.get(mac) || 0);
    return Boolean(macs?.size) && !macs.has(mac);
  };
  let left = 0;
  const mine = new Map();
  let lastRow = 0;
  for (const r of day.buckets || []) {
    if (r[7] > HOUR_MS) return null; // a day already known to have no hours of its own
    const h = Math.floor(r[0] / HOUR_MS) * HOUR_MS;
    if (forgotten(r[1], h)) left += r[4] + r[5];
    else mine.set(h, (mine.get(h) || 0) + r[4] + r[5]);
    if (h > lastRow) lastRow = h;
  }
  if (!mine.size && !left) return null;
  const closed = day.end <= now;
  // An open day: only hours that are over, settled, and read by NetLens.
  const until = closed ? day.end : Math.min(now - SETTLE_MS, lastRow);
  const hours = [];
  let compared = 0;
  let unifi = 0;
  for (let t = day.start; t + HOUR_MS <= until; t += HOUR_MS) {
    if (!engine.has(t)) continue;
    compared += 1;
    const a = mine.get(t) || 0;
    const b = engine.get(t);
    unifi += b;
    if (apart(a, b, HOUR_MIN, HOUR_SHARE)) hours.push({ t, netlens: a, unifi: b });
  }
  if (!compared) return null;
  const whole = closed && compared === Math.round((day.end - day.start) / HOUR_MS);
  const total = trafficTotal(day.traffic) - left;
  return { total, unifi, hours, totalOff: whole && apart(total, unifi, DAY_MIN, DAY_SHARE) };
}

// One hour can differ by chance (a transfer cut at the hour in one count and not in the other);
// two, or the day's total, can not.
export const isOff = (r) => Boolean(r && (r.hours.length >= 2 || r.totalOff));
