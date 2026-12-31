// VPNs of every kind (UU-C-378): people coming in (VPN server, Teleport) and tunnels to elsewhere
// (VPN client, site-to-site, SD-WAN). Read with every update; each connection is one session with
// its start, end and data, kept 90 days. The top half is pure, for tests/vpn.test.mjs.
import * as db from "./db.js";
import * as unifi from "./unifi.js";

const KEEP_MS = 90 * 86400e3;
const num = (v) => (Number.isFinite(Number(v)) && v != null && v !== "" ? Number(v) : null);

const TYPES = {
  "wireguard-server": "WireGuard", "wireguard-client": "WireGuard", "openvpn-server": "OpenVPN", "openvpn-client": "OpenVPN", "openvpn-vpn": "OpenVPN",
  "l2tp-server": "L2TP", "pptp-server": "PPTP", "pptp-client": "PPTP", "l2tp-client": "L2TP", "ipsec-vpn": "IPsec", "uid-vpn": "Identity", teleport: "Teleport",
};
export const typeName = (t) => TYPES[String(t || "").toLowerCase()] || (t ? String(t).replace(/[-_]?(vpn|server|client)$/i, "") : null) || "VPN";

// The VPNs set up in UniFi, from its networks and settings.
export function configured({ networks = [], teleport = false, sdwan = [] }) {
  const kinds = { "remote-user-vpn": "server", "vpn-client": "client", "site-vpn": "site" };
  const out = networks
    .filter((n) => kinds[n.purpose])
    .map((n) => ({ id: n._id, kind: kinds[n.purpose], name: n.name || typeName(n.vpn_type), type: typeName(n.vpn_type), enabled: n.enabled !== false }));
  if (teleport) out.push({ id: "teleport", kind: "teleport", name: "Teleport", type: "Teleport", enabled: true });
  for (const s of sdwan) if (s) out.push({ id: String(s.id || s._id || s.name), kind: "sdwan", name: s.name || "SD-WAN", type: "SD-WAN", enabled: s.enabled !== false });
  return out;
}

// Who and what is connected right now, from UniFi's clients (type VPN or TELEPORT) and its tunnels.
export function connected({ clients = [], connections = [], vpns = [] }) {
  const byId = new Map(vpns.map((v) => [v.id, v]));
  const people = clients
    .filter((c) => c && (c.type === "VPN" || c.type === "TELEPORT") && String(c.status || "online").toLowerCase() === "online")
    .map((c) => ({
      id: String(c.id || c.mac || `${c.name}|${c.remote_ip}`),
      kind: c.type === "TELEPORT" ? "teleport" : "server",
      vpn: c.network_id || (c.type === "TELEPORT" ? "teleport" : null),
      name: c.display_name || c.name || c.hostname || "Remote user",
      via: c.network_name || byId.get(c.network_id)?.name || (c.type === "TELEPORT" ? "Teleport" : "VPN server"),
      type: c.type === "TELEPORT" ? "Teleport" : typeName(c.vpn_type || byId.get(c.network_id)?.type),
      remoteIp: c.remote_ip || null,
      ip: c.ip || null,
      since: num(c.assoc_time) ? num(c.assoc_time) * 1000 : null,
      // Bytes as for any client: tx reaches the device. Rates in bytes a second.
      down: num(c.tx_bytes), up: num(c.rx_bytes), downRate: num(c["tx_bytes-r"]), upRate: num(c["rx_bytes-r"]),
      up_: true,
    }));
  const tunnels = connections
    .filter((c) => c && c.network_id)
    .map((c) => {
      const v = byId.get(c.network_id);
      const rate = (bps, bytes) => (num(bps) != null ? num(bps) / 8 : num(bytes));
      return {
        id: String(c.network_id), kind: v?.kind || "client", vpn: c.network_id, name: v?.name || "VPN", via: v?.name || "VPN", type: v?.type || typeName(c.type),
        remoteIp: c.remote_ip || null, ip: c.ip || null, since: num(c.assoc_time) ? num(c.assoc_time) * 1000 : null,
        // The gateway's own end of a tunnel: rx came in through it.
        down: num(c.rx_bytes), up: num(c.tx_bytes), downRate: rate(c.rx_rate_bps, c["rx_bytes-r"]), upRate: rate(c.tx_rate_bps, c["tx_bytes-r"]),
        state: String(c.status || "UNKNOWN").toUpperCase(), up_: String(c.status).toUpperCase() === "CONNECTED",
      };
    });
  return [...people, ...tunnels].map(({ up_, ...x }) => ({ ...x, state: x.state || "CONNECTED", active: up_ }));
}

// One reading against the open sessions → the rows to save. A counter that fell, a new start time
// or a gap means a new session. Where UniFi gives only speeds, the data is added up from them.
export function follow(open, seen, now, gapMs) {
  const rows = [];
  const left = new Map(open.map((s) => [`${s.kind}|${s.id}`, s]));
  for (const c of seen.filter((x) => x.active)) {
    const key = `${c.kind}|${c.id}`;
    let s = left.get(key);
    left.delete(key);
    const again = s && ((c.since && s.since && Math.abs(c.since - s.since) > 90e3) || now - s.last > gapMs || (c.down != null && s.down > c.down && !s.estimated));
    if (again) rows.push({ ...s, ended: s.last });
    if (!s || again) s = { id: c.id, kind: c.kind, started: c.since && c.since <= now ? c.since : now, since: c.since, down: 0, up: 0, last: now };
    const estimated = c.down == null && c.up == null;
    const secs = Math.max(0, now - s.last) / 1000;
    rows.push({
      ...s, name: c.name, via: c.via, type: c.type, remoteIp: c.remoteIp || s.remoteIp || null, since: c.since ?? s.since ?? null, last: now, ended: null, estimated,
      down: estimated ? Math.round(s.down + (c.downRate || 0) * secs) : c.down || 0,
      up: estimated ? Math.round(s.up + (c.upRate || 0) * secs) : c.up || 0,
    });
  }
  for (const s of left.values()) rows.push({ ...s, ended: s.last });
  return rows;
}

// Everyone allowed in (UU-C-395). Names only: UniFi's answers also hold keys and passwords. `last` is
// when NetLens last saw them connected, `first` when it first saw them on the list.
export function keepUsers({ peers = null, accounts = null, vpns, old = [], seen = [], sessions = [], now }) {
  const before = new Map(old.map((u) => [u.id, u]));
  const named = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();
  const rows = [];
  for (const p of peers || []) if (p?._id || p?.id) rows.push({ id: String(p._id || p.id), name: p.name || "Unnamed", vpn: p.networkId || p.network_id || null, type: "WireGuard", ip: String(p.interface_ip || "").split("/")[0] || null });
  const others = vpns.filter((v) => v.kind === "server" && v.enabled && /OpenVPN|L2TP|PPTP/.test(v.type));
  if (others.length) for (const a of accounts || []) if (a?._id && a.name) rows.push({ id: String(a._id), name: a.name, vpn: others.length === 1 ? others[0].id : null, type: others.length === 1 ? others[0].type : "VPN", ip: null });
  // A list UniFi did not answer this time stays as it was.
  if (!peers) rows.push(...old.filter((u) => u.type === "WireGuard"));
  if (!accounts && others.length) rows.push(...old.filter((u) => u.type !== "WireGuard"));
  return rows.map((u) => {
    const was = before.get(u.id);
    const on = seen.some((c) => c.active && c.kind === "server" && ((u.ip && c.ip === u.ip) || named(c.name, u.name)));
    const past = sessions.filter((s) => s.kind === "server" && named(s.name, u.name)).reduce((m, s) => Math.max(m, s.last), 0);
    return { ...u, first: was?.first ?? now, last: on ? now : Math.max(was?.last || 0, past) || null, online: on };
  });
}
export function users() {
  try {
    return JSON.parse(db.getSetting("vpn_users", "[]")) || [];
  } catch {
    return [];
  }
}

// Tunnels that dropped or came back, for a message: [{ id, name, downAt, backAt }]. One you turned off
// or deleted in UniFi is no drop.
export function drops(sessions, vpns, now) {
  const out = [];
  for (const v of vpns.filter((x) => x.enabled && ["client", "site", "sdwan"].includes(x.kind))) {
    const mine = sessions.filter((s) => s.id === v.id && s.kind === v.kind).sort((a, b) => b.started - a.started);
    const [last, before] = mine;
    if (last?.ended) out.push({ id: v.id, name: v.name, downAt: last.ended, backAt: null });
    else if (last && before?.ended) out.push({ id: v.id, name: v.name, downAt: before.ended, backAt: last.started });
  }
  return out.filter((d) => now - d.downAt < 7 * 86400e3);
}

export const state = { at: 0, error: null };
let unsupportedUntil = 0;

// With every update. `networks`, `teleport` and `sdwan` come from the hourly settings read.
export async function refresh(now, { networks, teleport, sdwan }, everyMs) {
  const vpns = configured({ networks, teleport, sdwan });
  if (now < unsupportedUntil) return;
  if (!vpns.some((v) => v.enabled)) {
    for (const r of follow(db.openVpnSessions(), [], now, 0)) db.saveVpnSession(r);
    db.setSetting("vpn_now", JSON.stringify({ at: now, vpns, connected: [] }));
    state.at = now;
    return;
  }
  try {
    const [clients, connections] = await Promise.all([unifi.getClientsV2(), unifi.getVpnConnections()]);
    const seen = connected({ clients, connections, vpns });
    for (const r of follow(db.openVpnSessions(), seen, now, Math.max(20 * 60e3, everyMs * 2.5))) db.saveVpnSession(r);
    db.pruneVpnSessions(now - KEEP_MS);
    db.setSetting("vpn_now", JSON.stringify({ at: now, vpns, connected: seen }));
    const servers = vpns.filter((v) => v.enabled && v.kind === "server");
    const [peers, accounts] = await Promise.all([servers.some((v) => v.type === "WireGuard") ? unifi.getWireguardUsers().catch(() => null) : [], servers.some((v) => v.type !== "WireGuard") ? unifi.getRadiusUsers().catch(() => null) : []]);
    db.setSetting("vpn_users", JSON.stringify(keepUsers({ peers, accounts, vpns, old: users(), seen, sessions: db.vpnSessions(now - KEEP_MS), now })));
    Object.assign(state, { at: now, error: null });
  } catch (err) {
    state.error = err.message;
    if (err.status === 404) unsupportedUntil = now + 24 * 3600e3; // an older console: ask again tomorrow
  }
}

export function summary(days, now) {
  let cur = null;
  try {
    cur = JSON.parse(db.getSetting("vpn_now", "null"));
  } catch {
    cur = null;
  }
  return { at: cur?.at || null, vpns: cur?.vpns || [], connected: cur?.connected || [], users: (cur?.vpns || []).some((v) => v.enabled && v.kind === "server") ? users() : [], sessions: db.vpnSessions(now - days * 86400e3) };
}
