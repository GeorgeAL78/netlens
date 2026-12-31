// Names for addresses UniFi could not name (UU-C-367): the server's own name (reverse DNS) and what
// its registry calls the block (RDAP, through rdap.net). Optional and off by default, because the
// services asked learn which addresses this network talks to. Slow on purpose, in the background,
// and every answer is kept 30 days; pages only read what is stored.
import * as db from "./db.js";
import { reverse } from "./doh.js";
import { logError } from "./log.js";
import * as activity from "./activity.js";
import { VIEW_WORKER } from "./role.js";

const KEEP_MS = 30 * 86400e3;
const PER_RUN = 40;
const PAUSE_MS = 1500;
const RDAP = "https://www.rdap.net/ip/";
const PRIVATE = /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|2[3-5]\d)\./;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
export const isPublic = (ip) => IPV4.test(ip) && ip.split(".").every((p) => Number(p) < 256) && !PRIVATE.test(`${ip}.`);

export const enabled = () => db.getSetting("name_addresses", "") === "1";

const toInt = (ip) => ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);

let cached = { at: 0, map: new Map() };
// What is known about an address: { ptr, block, org } or null. Nothing while the setting is off.
export function known(ip) {
  const now = Date.now();
  if (now - cached.at > 5000) cached = { at: now, map: enabled() ? new Map(db.addressNames().map((r) => [r.ip, r])) : new Map() };
  return cached.map.get(ip) || null;
}
export const forget = () => {
  cached.at = 0;
};

// The registry's answer, over HTTPS all the way. A registry without the address answers 404.
export async function registry(ip, get = fetch) {
  const opts = { headers: { accept: "application/rdap+json" }, signal: AbortSignal.timeout(8000) };
  const first = await get(RDAP + ip, { ...opts, redirect: "manual" });
  let res = first;
  if (first.status >= 300 && first.status < 400) {
    const to = new URL(first.headers.get("location"), RDAP);
    if (to.protocol !== "https:") return null;
    res = await get(to.href, opts);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw Object.assign(new Error(`rdap.net answered ${res.status}`), { status: res.status });
  const j = await res.json();
  const who = (j.entities || []).find((e) => (e.roles || []).includes("registrant"));
  const org = (who?.vcardArray?.[1] || []).find((v) => v[0] === "fn")?.[3];
  const v4 = IPV4.test(j.startAddress || "") && IPV4.test(j.endAddress || "");
  return {
    block: String(j.name || "").slice(0, 80) || null,
    // RIPE often lists a maintainer's handle there, not a name.
    org: /(^|-)mnt(-|$)/i.test(org || "") ? null : String(org || "").slice(0, 80) || null,
    start: v4 ? toInt(j.startAddress) : toInt(ip),
    end: v4 ? toInt(j.endAddress) : toInt(ip),
  };
}

let running = false;
let restUntil = 0;
// Looks up the busiest unnamed addresses not yet known. `candidates()` lists them, busiest first.
export async function refresh(candidates, now = Date.now()) {
  if (VIEW_WORKER || process.env.NETLENS_OFFLINE === "1" || running || !enabled() || now < restUntil) return 0;
  running = true;
  let done = 0;
  let named = 0;
  try {
    db.pruneAddressNames(now - KEEP_MS);
    const have = new Map(db.addressNames().map((r) => [r.ip, r]));
    // One answer covers its whole block; a very large one is split further by its owner, so it is not
    // taken for the addresses around it.
    const blocks = [...have.values()].filter((r) => r.block && r.end - r.start < 65536);
    for (const ip of candidates().filter((a) => isPublic(a) && !have.has(a)).slice(0, PER_RUN)) {
      if (!enabled()) break;
      const n = toInt(ip);
      const same = blocks.find((b) => n >= b.start && n <= b.end);
      const [ptr, reg] = await Promise.all([reverse(ip), same || registry(ip)]);
      const row = { ip, ptr, block: reg?.block || null, org: reg?.org || null, start: reg?.start ?? n, end: reg?.end ?? n };
      db.saveAddressName(row, Date.now());
      if (row.block && row.end - row.start < 65536) blocks.push(row);
      done += 1;
      if (ptr) named += 1;
      await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
  } catch (err) {
    // Refused, throttled or no internet: leave the services alone for an hour.
    restUntil = Date.now() + 3600e3;
    logError("address names", err);
    activity.note("names", "Address lookups stopped by an error; trying again in an hour.", { level: "warn" });
  } finally {
    running = false;
    // One entry a day, which grows.
    if (done) {
      forget();
      const key = `names:${new Date().toDateString()}`;
      const old = db.activityByKey(key);
      const total = (old?.total || 0) + done;
      const all = (old?.done || 0) + named;
      activity.progress("names", key, `Looked up ${total.toLocaleString("en-US")} address${total === 1 ? "" : "es"} UniFi gave no name; ${all.toLocaleString("en-US")} of the servers have a name of their own.`, { done: all, total, state: "done" });
    }
  }
  return done;
}
