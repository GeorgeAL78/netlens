// Messages to the owner (UU-C-381): ntfy, Telegram, Pushover, a webhook (Home Assistant) and email.
// Off until a way to send is set up. Each thing is told once; nothing is lost while the internet is
// down or during quiet hours, it is sent afterwards. Keys and passwords never leave this file
// except to the service they belong to, and never reach a log or an answer of the API.
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import * as db from "./db.js";

const HOUR = 3600e3;
const LATE_MS = 24 * HOUR; // older than this is no longer news
const KEEP_MS = 90 * 24 * HOUR;
export const CHANNELS = ["ntfy", "telegram", "pushover", "webhook", "email"];
export const KINDS = ["internet", "equipment", "device", "limit", "threat", "vpn", "tunnel"];
const FIELDS = {
  ntfy: { url: "text", topic: "text", token: "secret" },
  telegram: { token: "secret", chat: "text" },
  pushover: { token: "secret", user: "secret" },
  webhook: { url: "secret" }, // the address itself is the key
  email: { host: "text", port: "text", user: "text", pass: "secret", from: "text", to: "text" },
};
const NEEDS = { ntfy: ["url", "topic"], telegram: ["token", "chat"], pushover: ["token", "user"], webhook: ["url"], email: ["host", "from", "to"] };
const DEFAULTS = {
  channels: Object.fromEntries(CHANNELS.map((c) => [c, { on: false, ...(c === "ntfy" ? { url: "https://ntfy.sh" } : c === "email" ? { port: "587" } : {}) }])),
  tell: { internet: true, equipment: true, device: true, limit: true, threat: true, vpn: false, tunnel: true, coming: true },
  watch: [], // devices to tell about: { mac, came, left, after, since } (UU-C-394)
  quiet: { on: false, from: "22:00", to: "07:00" },
  report: { on: true, day: 0, hour: 18 },
  since: null, // when messages were first switched on: nothing older is told
};

export function config() {
  let c = {};
  try {
    c = JSON.parse(db.getSetting("notify", "{}")) || {};
  } catch {
    c = {};
  }
  return {
    ...DEFAULTS, ...c,
    channels: Object.fromEntries(CHANNELS.map((n) => [n, { ...DEFAULTS.channels[n], ...c.channels?.[n] }])),
    tell: { ...DEFAULTS.tell, ...c.tell }, quiet: { ...DEFAULTS.quiet, ...c.quiet }, report: { ...DEFAULTS.report, ...c.report }, watch: Array.isArray(c.watch) ? c.watch : [],
  };
}
export const isReady = (name, ch) => NEEDS[name].every((f) => String(ch?.[f] || "").trim());
export const active = (c = config()) => CHANNELS.filter((n) => c.channels[n].on && isReady(n, c.channels[n]));

// What the browser may know: a secret is only "set" or not.
export function shown(c = config()) {
  return {
    ...c,
    channels: Object.fromEntries(CHANNELS.map((n) => [n, { on: c.channels[n].on, ready: isReady(n, c.channels[n]), ...Object.fromEntries(Object.entries(FIELDS[n]).map(([f, type]) => (type === "secret" ? [`${f}Set`, Boolean(c.channels[n][f])] : [f, c.channels[n][f] || ""]))) }])),
  };
}

const AWAY = [15, 30, 60, 120]; // minutes away before it counts as gone
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// The changes of one save on top of what is stored. An empty secret keeps the old one; null removes it.
export function merged(old, body, now = Date.now()) {
  const c = structuredClone(old);
  for (const n of CHANNELS) {
    const b = body?.channels?.[n];
    if (!b) continue;
    for (const [f, type] of Object.entries(FIELDS[n])) {
      if (b[f] === undefined || (type === "secret" && b[f] === "")) continue;
      c.channels[n][f] = b[f] === null ? "" : String(b[f]).trim().slice(0, 500);
    }
    if (typeof b.on === "boolean") c.channels[n].on = b.on;
    for (const f of ["url"]) if (FIELDS[n][f] && c.channels[n][f] && !/^https?:\/\/[^\s/]+/i.test(c.channels[n][f])) throw new Error("The address must start with http:// or https://");
    if (c.channels[n].on && !isReady(n, c.channels[n])) throw new Error("Fill in the fields before switching this on");
  }
  for (const k of KINDS) if (typeof body?.tell?.[k] === "boolean") c.tell[k] = body.tell[k];
  if (body?.quiet) {
    if (typeof body.quiet.on === "boolean") c.quiet.on = body.quiet.on;
    for (const f of ["from", "to"]) if (TIME.test(body.quiet[f] || "")) c.quiet[f] = body.quiet[f];
  }
  if (body?.report) {
    if (typeof body.report.on === "boolean") c.report.on = body.report.on;
    const d = Number(body.report.day), h = Number(body.report.hour);
    if (body.report.day != null && Number.isInteger(d) && d >= 0 && d <= 6) c.report.day = d;
    if (body.report.hour != null && Number.isInteger(h) && h >= 0 && h <= 23) c.report.hour = h;
  }
  if (body?.watch) {
    const w = body.watch;
    const mac = String(w.mac || "").toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) throw new Error("Pick a device");
    const had = c.watch.find((x) => x.mac === mac);
    const next = { mac, came: true, left: true, after: 30, since: now, ...had };
    for (const f of ["came", "left"]) if (typeof w[f] === "boolean") next[f] = w[f];
    if (AWAY.includes(Number(w.after))) next.after = Number(w.after);
    if (w.remove || (!next.came && !next.left)) c.watch = c.watch.filter((x) => x.mac !== mac);
    // A changed choice starts now: what it would have told before is not news.
    else if (had) c.watch = c.watch.map((x) => (x.mac === mac ? { ...next, since: now } : x));
    else if (c.watch.length >= 30) throw new Error("At most 30 devices");
    else c.watch = [...c.watch, next];
  }
  // Switched on now, or again: what happened before is not news.
  const was = active(old).length > 0, is = active(c).length > 0;
  if (is && (!was || !c.since)) c.since = now;
  return c;
}
export function save(body) {
  const old = config();
  const c = merged(old, body);
  db.setSetting("notify", JSON.stringify(c));
  if (!active(c).length) db.dropQueuedMessages();
  return shown(c);
}

// ---- when ------------------------------------------------------------------------------------
export function localTime(now, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz || undefined, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(now).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, hour: Number(p.hour), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].findIndex((d) => String(p.weekday).startsWith(d)) };
}
export function isQuiet(q, time) {
  if (!q?.on || q.from === q.to) return false;
  return q.from < q.to ? time >= q.from && time < q.to : time >= q.from || time < q.to;
}
export const reportDue = (r, t) => Boolean(r?.on) && t.weekday === r.day && t.hour >= r.hour;

// ---- what ------------------------------------------------------------------------------------
// Things to tell from the state of the network. `findings`: Overview's notes of today; `outages`: of
// the line; `equipment`: [{ mac, name, offSince }]; `told(key)`: was this told already?
const OFF_MS = 10 * 60e3; // shorter is a restart
export function events({ findings = [], outages = [], equipment = [], vpn = [], tunnels = [], comings = [], consoleGone = null, now, clock, told = () => false }) {
  const out = [];
  const span = (m) => (m < 120 ? `${m} minutes` : `${Math.round(m / 60)} hours`);
  for (const o of outages) {
    if (o.minutes * 60e3 < OFF_MS) continue;
    if (o.to == null) out.push({ key: `inet-down-${o.from}`, kind: "internet", level: "bad", ts: o.from + OFF_MS, title: "The internet is down", text: `Since ${clock(o.from)}.` });
    else out.push({ key: `inet-up-${o.from}`, kind: "internet", level: "warn", ts: o.to, title: "The internet is back", text: `It was down for ${span(o.minutes)}, from ${clock(o.from)} to ${clock(o.to)}.`, replaces: `inet-down-${o.from}` });
  }
  if (consoleGone) out.push({ key: `console-${consoleGone}`, kind: "internet", level: "bad", ts: consoleGone + 30 * 60e3, title: "NetLens can't reach your UniFi console", text: `Nothing was read since ${clock(consoleGone)}.` });
  for (const d of equipment) {
    if (d.offSince != null && now - d.offSince >= OFF_MS) out.push({ key: `dev-off-${d.mac}-${d.offSince}`, kind: "equipment", level: "bad", ts: d.offSince + OFF_MS, title: `${d.name} is offline`, text: `Since ${clock(d.offSince)}.` });
    if (d.backAt != null && told(`dev-off-${d.mac}-${d.wasOffSince}`)) out.push({ key: `dev-on-${d.mac}-${d.wasOffSince}`, kind: "equipment", level: "info", ts: d.backAt, title: `${d.name} is back online`, text: `It was offline for ${span(Math.max(1, Math.round((d.backAt - d.wasOffSince) / 60e3)))}.`, replaces: `dev-off-${d.mac}-${d.wasOffSince}` });
  }
  for (const f of findings) {
    const id = String(f.id);
    if (id.startsWith("new-")) out.push({ key: id, kind: "device", level: "warn", ts: f.ts, title: f.title, text: [f.about, f.text].filter(Boolean).join(" ") });
    else if (id.startsWith("alert-")) out.push({ key: id, kind: "limit", level: "warn", ts: f.ts, title: f.title, text: f.text || "" });
    else if (id.startsWith("threat-") && f.level === "bad") out.push({ key: id, kind: "threat", level: "bad", ts: f.ts, title: f.title, text: f.text || "" });
    else if (id.startsWith("dev-hot-") && f.level === "bad") out.push({ key: `${id}-${new Date(now).toISOString().slice(0, 10)}`, kind: "equipment", level: "bad", ts: now, title: f.title, text: f.text || "" });
  }
  for (const v of vpn) out.push({ key: `vpn-${v.kind}-${v.id}-${v.started}`, kind: "vpn", level: "info", ts: v.started, title: `${v.name} connected from outside`, text: `Through ${v.via} at ${clock(v.started)}${v.remoteIp ? `, from ${v.remoteIp}` : ""}.` });
  for (const t of tunnels) {
    const down = `tunnel-down-${t.id}-${t.downAt}`;
    if (t.backAt == null && now - t.downAt >= OFF_MS) out.push({ key: down, kind: "tunnel", level: "bad", ts: t.downAt + OFF_MS, title: `The VPN ${t.name} is down`, text: `Since ${clock(t.downAt)}.` });
    else if (t.backAt != null && told(down)) out.push({ key: `tunnel-up-${t.id}-${t.downAt}`, kind: "tunnel", level: "info", ts: t.backAt, title: `The VPN ${t.name} is back`, text: `It was down for ${span(Math.max(1, Math.round((t.backAt - t.downAt) / 60e3)))}.`, replaces: down });
  }
  for (const e of comings) {
    const left = e.kind === "left";
    out.push({ key: `${e.kind}-${e.mac}-${e.at}`, kind: "coming", level: "info", ts: e.ts, title: left ? `${e.name} left the network` : `${e.name} is back on the network`, text: left ? `Last seen around ${clock(e.at)}.` : `Seen at ${clock(e.at)}, after ${span(Math.round(e.away / 60e3))} away.` });
  }
  return out;
}

// Several at once become one message.
export function compose(items) {
  if (items.length === 1) return { title: items[0].title, text: items[0].text, level: items[0].level };
  const level = items.some((i) => i.level === "bad") ? "bad" : items.some((i) => i.level === "warn") ? "warn" : "info";
  const some = items.slice(0, 12);
  return { title: `NetLens: ${items.length} messages`, text: some.map((i) => `• ${i.title}${i.text ? `: ${i.text.split("\n")[0]}` : ""}`).join("\n") + (items.length > some.length ? `\n…and ${items.length - some.length} more on the Alerts page` : ""), level };
}

export function queue(list, now = Date.now()) {
  const c = config();
  const left = active(c);
  if (!left.length || !c.since) return 0;
  let n = 0;
  for (const e of list) {
    if (e.kind !== "report" && (!c.tell[e.kind] || e.ts < c.since || now - e.ts > LATE_MS)) continue;
    // It ended before the first message got out: the second says it all.
    if (e.replaces && db.messageState(e.replaces) === "queued") db.finishMessage(e.replaces, "skipped", now);
    n += db.addMessage({ key: e.key, kind: e.kind, level: e.level, title: String(e.title).slice(0, 250), text: String(e.text || "").slice(0, 3000), ts: e.ts, left: JSON.stringify(left) });
  }
  return n;
}
export const told = (key) => db.messageState(key) != null;

// ---- how -------------------------------------------------------------------------------------
async function post(url, options) {
  let res;
  try {
    res = await fetch(url, { method: "POST", signal: AbortSignal.timeout(15000), ...options });
  } catch (err) {
    // Never the address: Telegram's and a webhook's hold the key.
    const why = err.name === "TimeoutError" ? "no answer in 15 seconds" : err.cause?.code || "could not connect";
    throw new Error(`could not be reached (${why})`);
  }
  await res.arrayBuffer().catch(() => null);
  if (!res.ok) throw new Error(`answered ${res.status}${res.status === 401 || res.status === 403 ? ": the key or password was refused" : res.status === 404 ? ": not found, check the address and the key" : res.status === 429 ? ": too many messages" : ""}`);
}
const json = (body, headers = {}) => ({ headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

export async function send(name, ch, m) {
  if (process.env.NETLENS_OFFLINE === "1") throw new Error("NetLens is offline (NETLENS_OFFLINE=1): nothing is sent");
  const text = m.text || m.title;
  if (name === "ntfy") return post(ch.url.replace(/\/+$/, ""), json({ topic: ch.topic, title: m.title, message: text, priority: m.level === "bad" ? 4 : 3 }, ch.token ? { authorization: `Bearer ${ch.token}` } : {}));
  if (name === "telegram") return post(`https://api.telegram.org/bot${encodeURIComponent(ch.token).replace(/%3A/gi, ":")}/sendMessage`, json({ chat_id: ch.chat, text: m.text ? `${m.title}\n${m.text}` : m.title }));
  if (name === "pushover") return post("https://api.pushover.net/1/messages.json", json({ token: ch.token, user: ch.user, title: m.title, message: text }));
  if (name === "webhook") return post(ch.url, json({ title: m.title, message: text, level: m.level, source: "NetLens" }));
  if (name === "email") {
    const port = Number(ch.port) || 587;
    const mail = nodemailer.createTransport({ host: ch.host, port, secure: port === 465, auth: ch.user ? { user: ch.user, pass: ch.pass || "" } : undefined, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 });
    try {
      await mail.sendMail({ from: ch.from, to: ch.to, subject: m.title, text });
    } catch (err) {
      throw new Error(err.code === "EAUTH" ? "the mail server refused the name or password" : `the mail server failed (${err.code || "error"})`);
    } finally {
      mail.close();
    }
    return undefined;
  }
  throw new Error("unknown");
}
export async function test(name) {
  const c = config();
  if (!CHANNELS.includes(name)) throw new Error("Unknown way to send");
  if (!isReady(name, c.channels[name])) throw new Error("Fill in the fields and save first");
  await send(name, c.channels[name], { title: "NetLens test", text: "Messages from NetLens arrive here.", level: "info" });
}

let busy = false;
// Every minute: send what waits. A failure is tried again after 1, 2, 4… up to 60 minutes.
export async function deliver({ now = Date.now(), tz = null, sender = send } = {}) {
  if (busy) return 0;
  const c = config();
  const on = active(c);
  if (!on.length || isQuiet(c.quiet, localTime(now, tz).time)) return 0;
  busy = true;
  let sent = 0;
  try {
    const waiting = db.queuedMessages();
    for (const m of waiting) if (now - m.ts > LATE_MS) db.finishMessage(m.key, "expired", now);
    const due = waiting.filter((m) => now - m.ts <= LATE_MS && (m.next_at || 0) <= now).map((m) => ({ ...m, left: JSON.parse(m.left).filter((n) => on.includes(n)) }));
    if (!due.length) return 0;
    const errors = new Map();
    const done = new Set();
    for (const name of on) {
      const mine = due.filter((m) => m.left.includes(name));
      // The weekly report is always its own message.
      const news = mine.filter((m) => m.kind !== "report");
      for (const batch of [...(news.length > 3 ? [news] : news.map((m) => [m])), ...mine.filter((m) => m.kind === "report").map((m) => [m])]) {
        try {
          await sender(name, c.channels[name], compose(batch));
          for (const m of batch) done.add(`${name}|${m.key}`);
          sent += 1;
        } catch (err) {
          for (const m of batch) errors.set(m.key, `${name}: ${err.message}`);
        }
      }
    }
    for (const m of due) {
      const left = m.left.filter((n) => !done.has(`${n}|${m.key}`));
      if (!left.length) db.finishMessage(m.key, "sent", now);
      else db.retryMessage(m.key, JSON.stringify(left), m.tries + 1, now + Math.min(60, 2 ** m.tries) * 60e3, errors.get(m.key) || null);
    }
    db.pruneMessages(now - KEEP_MS);
  } finally {
    busy = false;
  }
  return sent;
}

// A topic nobody can guess: on ntfy.sh the name is the only lock.
export const newTopic = () => `netlens-${crypto.randomBytes(9).toString("base64url").replace(/[-_]/g, "x")}`;
export const log = (limit = 60) => db.messageLog(limit);
