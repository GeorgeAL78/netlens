// Live traffic (UU-C-256): the internet line, the busiest devices and every switch / gateway
// port, read from UniFi every few seconds while someone has a live view open, and pushed to
// them as Server-Sent Events. Nothing is stored: the last 15 minutes stay in memory for a view
// that opens later. With nobody watching, nothing is read.
//
// UniFi's rates ("-r" fields, bytes per second) are its own short averages: on the owner's UCG
// Fiber the internet line's refreshed about every 5 seconds, devices' about every second. Each
// read is three small requests (stat/health, stat/sta, stat/device; ~50 ms each there).
import * as unifi from "./unifi.js";
import * as db from "./db.js";
import { guestKind, overrides } from "./guests.js";
import { bandName } from "./insights.js";

const TICK_MS = 2500;
const KEEP_MS = 15 * 60 * 1000;
const viewers = new Set();
const points = []; // { ts, down, up } in bits per second, the internet line
// Per device and per port, the last 15 minutes (UU-C-258): small graphs beside each, and the line
// a click draws over the main graph. Key: a device's MAC, or "<switch MAC>|<port>".
const devSeries = new Map(); // mac -> { name, via, port, wired, pts: [[ts, down, up]] }
const portSeries = new Map(); // key -> { device, mac, idx, on, speed, wan, pts: [[ts, toDevice, fromDevice]] }
let latest = null; // the newest full frame
let timer = null;
let busy = false;
let lastError = null;

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const lower = (v) => String(v || "").toLowerCase();

// Demo / offline: a made-up line and devices, so the page and its screenshots work without a
// console (NETLENS_OFFLINE=1 never contacts UniFi).
function demoFrame(ts) {
  const s = ts / 1000;
  const wave = (a, f, p = 0) => Math.max(0, a * (0.55 + 0.45 * Math.sin(s / f + p)));
  const down = wave(180e6, 9) + wave(60e6, 2.3, 1);
  const up = wave(18e6, 7, 2) + wave(4e6, 1.7);
  const devices = [
    { mac: "demo-1", name: "Media server", via: "Office switch", down: wave(120e6, 9), up: wave(9e6, 7, 2) },
    { mac: "demo-2", name: "Laptop", via: "Living room AP", down: wave(45e6, 2.3, 1), up: wave(3e6, 1.7) },
    { mac: "demo-3", name: "Living room TV", via: "Gateway", down: wave(25e6, 5, 3), up: 2e5 },
    { mac: "demo-4", name: "Phone", via: "Upstairs AP", down: wave(6e6, 3, 4), up: wave(1e6, 2) },
  ];
  const ports = [
    { device: "Gateway", mac: "demo-gw", ports: [{ idx: 1, on: "Living room TV", speed: 100, toDevice: devices[2].down, fromDevice: devices[2].up }, { idx: 4, on: "internet", wan: true, speed: 1000, toDevice: up, fromDevice: down }] },
    { device: "Office switch", mac: "demo-sw", ports: [{ idx: 1, on: "uplink to Gateway", uplink: true, speed: 2500, toDevice: devices[0].up + 5e4, fromDevice: devices[0].down + 1e5 }, { idx: 2, on: "Media server", speed: 2500, toDevice: devices[0].down, fromDevice: devices[0].up }, { idx: 3, on: "Office PC", speed: 2500, toDevice: 1e5, fromDevice: 5e4 }] },
  ];
  return { ts, down, up, devices, ports, demo: true };
}

// The strip and "Who is connected" (UU-C-394) in the demo: its own stored devices.
function demoNow() {
  const gear = db.latestDeviceSamples();
  const nameOf = new Map(gear.map((d) => [lower(d.mac), d.name]));
  const names = new Map(db.listStoredClients().map((c) => [lower(c.mac), c.name || c.hostname]));
  const who = [...db.latestClientSamples().values()].map((c) => ({ mac: lower(c.mac), name: names.get(lower(c.mac)) || c.mac, wired: Boolean(c.wired), via: nameOf.get(lower(c.ap_mac)) || null, band: c.wired ? null : bandName(c.radio), essid: c.wired ? null : c.essid || null }));
  const gw = gear.find((d) => d.type === "udm");
  return { who, aps: gear.filter((d) => d.type === "uap").map((d) => ({ name: d.name, on: d.state === 1 })), state: { gateway: gw?.name || null, cpu: gw?.cpu == null ? null : Math.round(gw.cpu), mem: gw?.mem == null ? null : Math.round(gw.mem), latency: 9, line: "ok" } };
}

async function readFrame(ts) {
  if (process.env.NETLENS_OFFLINE === "1") return { ...demoFrame(ts), ...demoNow() };
  const [health, stations, devices] = await Promise.all([unifi.getHealth(), unifi.getStations(), unifi.getDevices()]);
  const wan = health.find((h) => h.subsystem === "wan") || {};
  const names = new Map(devices.map((d) => [lower(d.mac), d.name || d.model]));
  const stored = new Map(db.listStoredClients().map((c) => [lower(c.mac), c.name || c.hostname]));
  const nameOf = (c) => stored.get(lower(c.mac)) || c.name || c.hostname || c.mac;
  // Devices: tx is what the network sent to the device (its download), rx what it sent.
  const devs = stations
    .map((c) => {
      const down = c.is_wired ? n(c["wired-tx_bytes-r"]) : n(c["tx_bytes-r"]);
      const up = c.is_wired ? n(c["wired-rx_bytes-r"]) : n(c["rx_bytes-r"]);
      return { mac: lower(c.mac), name: nameOf(c), via: names.get(lower(c.is_wired ? c.sw_mac : c.ap_mac)) || null, port: c.is_wired ? c.sw_port ?? null : null, wired: Boolean(c.is_wired), down: down * 8, up: up * 8 };
    })
    .filter((d) => d.down + d.up > 0)
    .sort((a, b) => b.down + b.up - (a.down + a.up))
    .slice(0, 12);
  // What is on each port: equipment linked there, else the wired devices UniFi lists on it.
  // A server's containers and VMs share its port (each with its own MAC), so the port is named
  // after the one physical device, as on the Network map (UU-C-264); "+N" when there are more.
  const own = overrides();
  const byPort = new Map();
  for (const c of stations) if (c.is_wired && c.sw_mac && c.sw_port != null) {
    const k = `${lower(c.sw_mac)}|${c.sw_port}`;
    if (!byPort.has(k)) byPort.set(k, []);
    byPort.get(k).push(c);
  }
  const onPort = new Map();
  for (const [k, list] of byPort) {
    const virtual = (c) => (own[lower(c.mac)] && own[lower(c.mac)] !== "none") || (own[lower(c.mac)] !== "none" && guestKind(lower(c.mac), c.oui, true));
    const physical = list.filter((c) => !virtual(c));
    const pick = physical.length ? physical : list;
    onPort.set(k, pick.length > 1 ? `${nameOf(pick[0])} +${pick.length - 1}` : nameOf(pick[0]));
  }
  for (const d of devices) if (d.uplink?.uplink_mac && d.uplink.uplink_remote_port != null) onPort.set(`${lower(d.uplink.uplink_mac)}|${d.uplink.uplink_remote_port}`, d.name || d.model);
  const ports = devices
    .filter((d) => (d.port_table || []).length)
    .map((d) => ({
      device: d.name || d.model,
      mac: lower(d.mac),
      // rx = into the port from the device on it, tx = out of the port to it. The uplink (this
      // device's own link toward the gateway) is named after the device at its other end.
      ports: d.port_table
        .filter((p) => p.up)
        .map((p) => {
          const wan = /^wan/i.test(p.network_name || "");
          const uplink = !wan && (Boolean(p.is_uplink) || (d.uplink?.port_idx != null && n(d.uplink.port_idx) === n(p.port_idx)));
          const up = uplink ? `uplink to ${names.get(lower(d.uplink?.uplink_mac)) || "the network"}` : null;
          return { idx: n(p.port_idx), on: wan ? "internet" : up || onPort.get(`${lower(d.mac)}|${p.port_idx}`) || null, wan: wan || undefined, uplink: uplink || undefined, speed: n(p.speed) || null, toDevice: n(p["tx_bytes-r"]) * 8, fromDevice: n(p["rx_bytes-r"]) * 8 };
        }),
    }));
  // Who is connected and how the gateway does (UU-C-394), from the same three answers.
  const who = stations.map((c) => ({ mac: lower(c.mac), name: nameOf(c), wired: Boolean(c.is_wired), via: names.get(lower(c.is_wired ? c.sw_mac : c.ap_mac)) || null, band: c.is_wired ? null : bandName(c.radio), essid: c.is_wired ? null : c.essid || null }));
  const aps = devices.filter((d) => d.type === "uap").map((d) => ({ name: d.name || d.model, on: d.state === 1 }));
  const gw = devices.find((d) => /^(udm|ugw|uxg)/.test(d.type || ""));
  const of = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
  const state = { gateway: gw ? gw.name || gw.model : null, cpu: of(gw?.["system-stats"]?.cpu), mem: of(gw?.["system-stats"]?.mem), latency: of(health.find((h) => h.subsystem === "www")?.latency), line: wan.status || null };
  return { ts, down: n(wan["rx_bytes-r"]) * 8, up: n(wan["tx_bytes-r"]) * 8, devices: devs, ports, who, aps, state };
}

const r = (v) => Math.round(v || 0);
function remember(frame) {
  const ts = frame.ts;
  for (const d of frame.devices || []) {
    const e = devSeries.get(d.mac) || { pts: [] };
    Object.assign(e, { name: d.name, via: d.via, port: d.port ?? null, wired: Boolean(d.wired) });
    e.pts.push([ts, r(d.down), r(d.up)]);
    devSeries.set(d.mac, e);
  }
  for (const g of frame.ports || []) {
    for (const p of g.ports) {
      const k = `${g.mac}|${p.idx}`;
      const e = portSeries.get(k) || { pts: [] };
      Object.assign(e, { device: g.device, mac: g.mac, idx: p.idx, on: p.on, speed: p.speed, wan: Boolean(p.wan), uplink: Boolean(p.uplink) });
      e.pts.push([ts, r(p.toDevice), r(p.fromDevice)]);
      portSeries.set(k, e);
    }
  }
  for (const m of [devSeries, portSeries]) {
    for (const [k, e] of m) {
      while (e.pts.length && e.pts[0][0] < ts - KEEP_MS) e.pts.shift();
      if (!e.pts.length) m.delete(k);
    }
  }
}

// The hour before, from what NetLens already records (UU-C-258): Network 11's 5-minute totals as
// an average rate, else the rate at each update; so the graph is full the moment it opens.
function coarse(now) {
  const from = now - 60 * 60e3;
  if (process.env.NETLENS_OFFLINE === "1") {
    // The demo's records are hours apart from "now"; a made-up hour instead.
    const out = [];
    const until = points[0]?.ts ?? now;
    for (let t = from; t < until; t += 60e3) out.push({ ts: t, down: r(demoFrame(t).down * 0.8), up: r(demoFrame(t).up * 0.8) });
    return out;
  }
  const engine = db.wanEngineIn(from, now);
  if (engine.length) return engine.filter((e) => e.duration > 0).map((e) => ({ ts: e.ts + e.duration, down: r(((e.rxBytes || 0) * 8 * 1000) / e.duration), up: r(((e.txBytes || 0) * 8 * 1000) / e.duration) }));
  return db.queryWanSamples(from, now).filter((w) => w.rx_rate != null).map((w) => ({ ts: w.ts, down: r(w.rx_rate * 8), up: r((w.tx_rate || 0) * 8) }));
}

// The device list only goes out when it changed: it is most of a reading.
let sentWho = null;
function broadcast(frame) {
  const who = frame.who && JSON.stringify([frame.who, frame.aps]);
  const { who: _w, aps: _a, ...rest } = frame;
  const line = `data: ${JSON.stringify(who && who === sentWho ? rest : frame)}\n\n`;
  if (who) sentWho = who;
  for (const res of viewers) res.write(line);
}

async function tick() {
  if (busy) return;
  busy = true;
  const ts = Date.now();
  try {
    const frame = await readFrame(ts);
    latest = frame;
    lastError = null;
    points.push({ ts, down: frame.down, up: frame.up });
    while (points.length && points[0].ts < ts - KEEP_MS) points.shift();
    remember(frame);
    // A 5-minute record finished meanwhile: the graph fills the part nobody watched (UU-C-395).
    if (ts - coarseAt > 30e3) {
      coarseAt = ts;
      const list = coarse(ts);
      if (list.at(-1)?.ts !== coarseSent) {
        coarseSent = list.at(-1)?.ts;
        frame.coarse = list;
      }
    }
    broadcast(frame);
    delete frame.coarse;
  } catch (err) {
    lastError = err.message;
    broadcast({ ts, error: err.message });
  } finally {
    busy = false;
  }
}

let coarseAt = 0;
let coarseSent = null;
function start() {
  if (timer) return;
  sentWho = null;
  coarseAt = 0;
  coarseSent = null;
  tick();
  timer = setInterval(tick, TICK_MS);
}
function stop() {
  clearInterval(timer);
  timer = null;
}

// GET /api/live: an event stream. The first event is the history kept so far and the newest
// frame; then one event per read. Reading stops when the last viewer leaves.
export function stream(req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.write(`retry: 5000\n`);
  const now = Date.now();
  const history = {
    points: points.filter((p) => p.ts >= now - KEEP_MS),
    coarse: coarse(now),
    devices: Object.fromEntries(devSeries),
    ports: Object.fromEntries(portSeries),
    latest,
    tickMs: TICK_MS,
    keepMs: KEEP_MS,
    error: lastError,
  };
  res.write(`event: history\ndata: ${JSON.stringify(history)}\n\n`);
  viewers.add(res);
  start();
  const ping = setInterval(() => res.write(`: keep-alive\n\n`), 20000);
  req.on("close", () => {
    clearInterval(ping);
    viewers.delete(res);
    if (!viewers.size) stop();
  });
}

// For checks against a console (one frame, no stream).
export { readFrame };

export const status = () => ({ viewers: viewers.size, running: Boolean(timer), points: points.length, error: lastError });
