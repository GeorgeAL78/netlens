// Speed tests from a phone to NetLens (UU-C-395): how fast the Wi-Fi is where you stand, kept with
// the room, access point, band and signal, so rooms can be compared. The internet line plays no part.
// The top half is pure, for tests/roomtest.test.mjs.
import crypto from "node:crypto";
import * as db from "./db.js";

const KEEP = 500;
const LIMIT_MS = 15e3; // one stream at most
const STREAMS = 24; // at once, all phones together
const num = (v, max) => (v != null && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max ? Number(v) : null);

export function result(body, now) {
  const down = num(body?.down, 1e5), up = num(body?.up, 1e5);
  if (!down && !up) throw new Error("The test gave no result");
  const round = (v) => (v == null ? null : Math.round(v * 10) / 10);
  return { at: now, room: String(body.room || "").trim().replace(/\s+/g, " ").slice(0, 40) || null, down: round(down), up: round(up), ping: round(num(body.ping, 1e5)), jitter: round(num(body.jitter, 1e5)) };
}

// Who asks (UU-C-397). Behind a reverse proxy the connection comes from the proxy, which passes the
// real address along in a header. Anyone can write that header, so this only ever names the tester:
// logins and lockouts keep to the connection itself. `ip` is null when a proxy doesn't say.
const plain = (v) => String(v || "").trim().replace(/^"|"$/g, "").replace(/^\[([^\]]*)\](:\d+)?$/, "$1").replace(/^::ffff:/i, "").replace(/^(\d+(?:\.\d+){3}):\d+$/, "$1");
export function sender(peer, headers = {}) {
  const forwarded = headers["x-forwarded-for"], real = headers["x-real-ip"], standard = headers.forwarded;
  const proxied = Boolean(forwarded || real || standard || headers.via || headers["x-forwarded-host"] || headers["x-forwarded-proto"] || headers["x-forwarded-server"]);
  if (!proxied) return { ip: plain(peer) || null, proxied };
  const first = String(forwarded || "").split(",")[0] || real || String(standard || "").match(/for=("[^"]*"|[^;,\s]+)/i)?.[1];
  return { ip: plain(first) || null, proxied };
}

// The reading closest to a test, for the access point and signal a device had then.
export const nearest = (samples, at) => samples.reduce((a, b) => (a && Math.abs(a.ts - at) <= Math.abs(b.ts - at) ? a : b), null);

// Per room: the middle of its tests, its newest signal and access point. Slowest first.
const middle = (l) => {
  const s = l.filter((v) => v != null).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
export function rooms(tests) {
  const by = new Map();
  for (const t of tests) if (t.room) by.set(t.room.toLowerCase(), [...(by.get(t.room.toLowerCase()) || []), t]);
  return [...by.values()].map((l) => {
    const newest = l.reduce((a, b) => (b.at > a.at ? b : a));
    return { room: newest.room, n: l.length, down: middle(l.map((t) => t.down)), up: middle(l.map((t) => t.up)), ping: middle(l.map((t) => t.ping)), signal: middle(l.map((t) => t.signal)), ap: newest.ap || null, band: newest.band || null, at: newest.at };
  }).sort((a, b) => (a.down ?? 0) - (b.down ?? 0));
}

export function stored() {
  try {
    return JSON.parse(db.getSetting("room_tests", "[]")) || [];
  } catch {
    return [];
  }
}
export function add(t) {
  const id = crypto.randomUUID();
  db.setSetting("room_tests", JSON.stringify([{ id, ...t }, ...stored()].slice(0, KEEP)));
  return id;
}
export function change(id, fields) {
  const all = stored();
  const t = all.find((x) => x.id === id);
  if (!t) return false;
  Object.assign(t, fields);
  db.setSetting("room_tests", JSON.stringify(all));
  return true;
}
export const without = (tests, ids) => tests.filter((t) => !ids.includes(t.id));
export const remove = (ids) => db.setSetting("room_tests", JSON.stringify(without(stored(), ids)));

// ---- the streams -----------------------------------------------------------------------------
let open = 0;
const noise = crypto.randomBytes(1 << 20); // can't be compressed on the way
function take(res) {
  if (open >= STREAMS) {
    res.status(429).json({ error: "Another test is running" });
    return false;
  }
  open += 1;
  res.once("close", () => (open -= 1));
  return true;
}
export function down(req, res) {
  if (!take(res)) return;
  // The last one asks nginx to pass the data straight on: by default it writes what the browser can't
  // take yet to disk, and the test would measure that disk (UU-C-400).
  res.set({ "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "Content-Encoding": "identity", "X-Accel-Buffering": "no" });
  const until = Date.now() + LIMIT_MS;
  const more = () => {
    while (!res.destroyed && Date.now() < until) if (!res.write(noise)) return void res.once("drain", more);
    res.end();
  };
  more();
}
export function up(req, res) {
  if (!take(res)) return;
  let bytes = 0;
  const stop = setTimeout(() => req.destroy(), LIMIT_MS * 2);
  req.on("data", (c) => {
    bytes += c.length;
    if (bytes > 128e6) req.destroy();
  });
  req.on("end", () => res.set("Cache-Control", "no-store").json({ bytes }));
  res.once("close", () => clearTimeout(stop));
}
