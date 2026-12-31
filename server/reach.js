// What each network may reach (UU-C-393): the other networks, the internet, device discovery and
// the DNS servers its devices are given. Worked out from the firewall rules in UniFi's order (the
// first one that fits decides), not from the switches alone: a rule can undo a switch. No database
// here, so the tests can stand in for a console.
import { inSubnet } from "./netsummary.js";

// How a rule's end fits a network: "all" of it, "part" of it, or not at all.
function fits(e, netId) {
  if (e.target === "ANY") return "all";
  if (e.target === "NETWORK") return netId && e.networks.includes(netId) !== Boolean(e.not) ? "all" : null;
  return "part";
}

// The answer for connections started in `from` towards `to` (a network, or null for the internet).
// `sometimes`: rules met on the way that change it for some hours, apps, addresses or ports.
// `devices`: how many rules are about single devices only.
export function between(from, to, fw, scheduleText = () => null) {
  const zoneOf = (n) => fw?.zones.find((z) => z.id === n.zone) || fw?.zones.find((z) => z.networks.includes(n.name)) || null;
  const src = zoneOf(from);
  const dst = to ? zoneOf(to) : fw?.zones.find((z) => z.key === "external");
  const off = to ? from.isolated : from.internet === false;
  if (!src || !dst) return { open: off ? false : null, by: null, sometimes: [], devices: 0 };
  const seen = [];
  let devices = 0;
  let last = null;
  const rules = fw.policies.filter((p) => p.enabled && p.source.zone === src.id && p.destination.zone === dst.id).sort((a, b) => a.index - b.index);
  for (const p of rules) {
    // Rules about answers or broken packets decide nothing about a new connection.
    if (p.stateType !== "ALL" || p.ipVersion === "IPV6") continue;
    const a = fits(p.source, from.id);
    if (!a) continue;
    if (a === "part") {
      if (!p.predefined) devices += 1;
      continue;
    }
    const b = fits(p.destination, to?.id);
    if (!b) continue;
    const when = scheduleText(p.schedule);
    const part = b === "part" || p.destination.port || p.source.port || p.protocol !== "all";
    if (!part && !when) {
      last = p;
      break;
    }
    seen.push({ rule: p.name, open: p.action === "ALLOW", when, part: Boolean(part) });
  }
  // UniFi's own last rule says "allow" also where a switch keeps the network apart.
  const open = !last ? (off ? false : null) : last.action === "ALLOW" && !(last.predefined && off);
  return { open, by: last && !last.predefined ? last.name : null, sometimes: seen.filter((s) => s.open !== open), devices };
}

// One row per network, and what deserves a look.
export function reachTable(cfg, fw, scheduleText) {
  const nets = (cfg?.networks || [])
    .filter((n) => n.enabled !== false && n.subnet && !["wan", "vpn-client", "site-vpn", "remote-user-vpn"].includes(n.purpose))
    .map((n) => ({ ...n, id: n._id }));
  const notes = [];
  const rows = nets.map((n) => {
    const others = nets.filter((o) => o !== n).map((o) => ({ name: o.name, ...between(n, o, fw, scheduleText) }));
    const wifi = (cfg.wlans || []).filter((w) => w.enabled && w.network === n.id);
    const open = others.filter((o) => o.open);
    if (n.purpose === "guest" && open.length) notes.push(`Guests on ${n.name} can reach ${open.map((o) => o.name).join(", ")}.`);
    if (n.isolated) for (const o of open) notes.push(`${n.name} is set to be kept apart, but ${o.by ? `the rule “${o.by}”` : "a rule"} lets it reach ${o.name}.`);
    // A DNS server on a network this one can't reach: names stop working.
    for (const ip of n.dns || []) {
      const at = nets.find((o) => o !== n && inSubnet(ip, o.subnet));
      const way = at && others.find((o) => o.name === at.name);
      if (way?.open === false && !way.sometimes.length) notes.push(`${n.name} is given the DNS server ${ip} on ${at.name}, which it can't reach.`);
    }
    return {
      id: n.id,
      name: n.name,
      others,
      internet: between(n, null, fw, scheduleText),
      discovery: n.mdns ?? null,
      dhcp: Boolean(n.dhcp),
      // null = the gateway itself; undefined (an older read) is left out.
      dns: n.dns,
      deviceIsolation: Boolean(n.deviceIsolation),
      wifiApart: wifi.filter((w) => w.isolated).map((w) => w.name),
    };
  });
  const links = rows.flatMap((r) => r.others);
  return { rows, notes, allOpen: links.length > 0 && links.every((l) => l.open && !l.sometimes.length), rules: Boolean(fw) };
}
