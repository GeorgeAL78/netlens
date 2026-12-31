// Ports open to the internet and who uses them (UU-C-395). Two kinds: the port forwards you made,
// and the ones a device opened by itself (UPnP, NAT-PMP). UniFi has no counters for them, so the use
// comes from its connection records: incoming ones to those ports, read hourly and kept 90 days.
import * as db from "./db.js";
import * as unifi from "./unifi.js";

const HOUR = 3600e3, DAY = 24 * HOUR;
const KEEP_MS = 90 * DAY;
const BACK_MS = 4 * DAY; // how long UniFi keeps connection records
const MANY = 1000; // ports worth asking UniFi for one by one
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const protocols = (p) => (!p || /all|both|tcp_udp/i.test(p) ? null : String(p).toLowerCase());

// "UPnP [Microsoft Multiplayer]" → "Microsoft Multiplayer"; "NAT-PMP 41642 UDP" names nothing.
export function program(name, toPort) {
  const s = String(name || "").replace(/^UPnP \[(.*)\]$/i, "$1").trim();
  if (/tailscale/i.test(s) || String(toPort) === "41641") return "Tailscale";
  return !s || /^(NAT-PMP|PCP)\b/i.test(s) ? null : s;
}

export const openedByDevices = (rows) =>
  Array.isArray(rows) ? rows.filter((r) => r?.is_upnp && r.dst_port).map((r) => ({ port: String(r.dst_port), to: r.fwd || "", toPort: String(r.fwd_port || r.dst_port), proto: r.proto || "tcp_udp", name: program(r.name, r.fwd_port) })) : null;

export const spans = (port) => String(port || "").split(",").map((p) => p.trim().split(/[-:]/).map(Number)).filter(([a]) => a > 0).map(([a, b = a]) => [a, b]);
const has = (port, n) => spans(port).some(([a, b]) => n >= a && n <= b);

export function list(fw) {
  const mine = (fw?.portForwards || []).filter((f) => f.enabled !== false).map((f) => ({ port: f.port, to: f.to, toPort: f.toPort || f.port, proto: f.proto, name: f.name || null, by: "rule", only: f.from || null }));
  return [...mine, ...(fw?.opened || []).map((o) => ({ ...o, by: "device", only: null }))];
}

// Every port number to ask for, or null when there are too many (then all incoming is read).
export function numbers(ports) {
  const out = new Set();
  for (const p of ports) for (const [a, b] of [...spans(p.port), ...spans(p.toPort)]) {
    if (b - a > MANY) return null;
    for (let n = a; n <= b; n += 1) out.add(n);
    if (out.size > MANY) return null;
  }
  return [...out].sort((a, b) => a - b);
}

export const hitOf = (f) => ({
  id: String(f.id || `${f.flow_start_time}|${f.source?.ip}|${f.source?.port}|${f.destination?.port}`),
  t: num(f.time || f.flow_start_time), port: num(f.destination?.port), proto: String(f.protocol || "").toLowerCase() || null, ip: f.source?.ip || null, region: f.source?.region || null, to: f.destination?.ip || null,
  // Sent by the side that started it: what came in.
  down: num(f.traffic_data?.bytes_tx), up: num(f.traffic_data?.bytes_rx), n: num(f.count) || 1, blocked: f.action === "blocked",
});

const fits = (p, h) => (!protocols(p.proto) || !h.proto || protocols(p.proto) === h.proto) && (has(p.port, h.port) || (h.to === p.to && has(p.toPort, h.port)));

// One row per open port with its use.
export function summary(ports, hits, nameOf = () => null) {
  return ports.map((p) => {
    const mine = hits.filter((h) => fits(p, h));
    const ok = mine.filter((h) => !h.blocked);
    const sum = (l, k) => l.reduce((s, h) => s + h[k], 0);
    return { ...p, device: nameOf(p.to), connections: sum(ok, "n"), blocked: sum(mine.filter((h) => h.blocked), "n"), down: sum(ok, "down"), up: sum(ok, "up"), last: ok.reduce((m, h) => Math.max(m, h.t), 0) || null, addresses: new Set(ok.map((h) => h.ip)).size, regions: [...new Set(ok.map((h) => h.region).filter(Boolean))] };
  }).sort((a, b) => b.connections - a.connections || spans(a.port)[0]?.[0] - spans(b.port)[0]?.[0]);
}

export async function refresh(fw, now = Date.now()) {
  const ports = list(fw);
  if (!ports.length) return;
  let mark = {};
  try {
    mark = JSON.parse(db.getSetting("port_hits", "{}")) || {};
  } catch {
    mark = {};
  }
  const key = ports.map((p) => `${p.proto}|${p.port}|${p.toPort}`).sort();
  // A port seen for the first time: also what UniFi still knows about it.
  const fresh = !mark.at || key.some((k) => !(mark.ports || []).includes(k));
  const start = fresh ? now - BACK_MS : Math.max(mark.at - 30 * 60e3, now - BACK_MS);
  const flows = await unifi.getIncoming({ startMs: start, endMs: now, ports: numbers(ports) });
  db.savePortHits(flows.map(hitOf).filter((h) => h.t && ports.some((p) => fits(p, h))));
  db.prunePortHits(now - KEEP_MS);
  db.setSetting("port_hits", JSON.stringify({ at: now, since: mark.since || start, ports: key }));
}
export function stored(fw, nameOf, now = Date.now(), days = 30) {
  let mark = {};
  try {
    mark = JSON.parse(db.getSetting("port_hits", "{}")) || {};
  } catch {
    mark = {};
  }
  return { at: mark.at || null, since: mark.at ? Math.max(mark.since || 0, now - days * DAY) : null, known: Array.isArray(fw?.opened), rows: summary(list(fw), db.portHits(now - days * DAY), nameOf) };
}
