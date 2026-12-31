// The front of a gateway or switch, and what a cable or a network looks like on the Network map
// (UU-C-396). Built from the ports UniFi reports, so it works for every model. Pure, tested by
// tests/frontpanel.test.mjs.

const PER_LINE = 12; // jacks that fit side by side on a card

// UniFi's words for a port: "GE", "2.5GE", "2P5GE", "10GE", "SFP", "SFP+", "SFP28", "QSFP28".
// Readings from before 2.57 have none: then the port's name tells an SFP slot from a jack.
export function portKind({ media = "", name = "" } = {}) {
  const m = String(media).toUpperCase() || (/SFP/i.exec(name) ? String(name).toUpperCase() : "");
  if (/SFP/.test(m)) return { sfp: true, max: /QSFP28/.test(m) ? 100000 : /QSFP/.test(m) ? 40000 : /SFP28/.test(m) ? 25000 : /SFP\s?\+/.test(m) ? 10000 : 1000 };
  const n = /^(\d+)(?:[.P](\d+))?GE/.exec(m);
  return { sfp: false, max: n ? Math.round(Number(`${n[1]}.${n[2] || 0}`) * 1000) : /^FE/.test(m) ? 100 : m === "GE" ? 1000 : null };
}

// Jacks first, SFP slots after them, in lines of at most 12. A 48-port front has its numbers in
// pairs, odd above even; the others count on from left to right.
export function lines(ports = []) {
  const list = ports.filter((p) => p.idx != null).sort((a, b) => a.idx - b.idx);
  const jacks = list.filter((p) => !portKind(p).sfp), slots = list.filter((p) => portKind(p).sfp);
  const out = [];
  if (jacks.length >= 40) {
    for (let i = 0; i < jacks.length; i += PER_LINE * 2) {
      const block = jacks.slice(i, i + PER_LINE * 2);
      out.push(block.filter((_, k) => k % 2 === 0), block.filter((_, k) => k % 2 === 1));
    }
  } else {
    const per = jacks.length <= PER_LINE ? PER_LINE : jacks.length % 8 === 0 && jacks.length <= 16 ? 8 : PER_LINE;
    for (let i = 0; i < jacks.length; i += per) out.push(jacks.slice(i, i + per));
  }
  // A slot is as wide as one and a half jacks.
  const last = out[out.length - 1];
  if (slots.length && last && last.length + slots.length * 1.5 <= PER_LINE) last.push(...slots);
  else for (let i = 0; i < slots.length; i += 8) out.push(slots.slice(i, i + 8));
  return out.filter((l) => l.length);
}

// The colour of a link by its speed in Mbps: class, and the words for the legend.
export const SPEEDS = [["s100", "100 Mbps or less, slow link"], ["s1", "1 Gbps"], ["s2", "2.5 Gbps"], ["s5", "5 Gbps"], ["s10", "10 Gbps or more"]];
export const speedClass = (mbps) => (!mbps ? "" : mbps <= 100 ? "s100" : mbps <= 1000 ? "s1" : mbps <= 2500 ? "s2" : mbps <= 5000 ? "s5" : "s10");

// The speed as printed on a jack (UU-C-402): "100M", "1G", "2.5G".
export const speedShort = (mbps) => (!mbps ? "" : mbps < 1000 ? `${mbps}M` : `${+(mbps / 1000).toFixed(1)}G`);

// One network or Wi-Fi name on the map: which equipment, ports and devices have something to do with it.
// `kids(node)`: the equipment plugged into it. Devices: a set of addresses; equipment too; ports as
// "address|port".
// `on(device)`: whether it is one of those followed.
export function follow(root, kids, on) {
  const devices = new Set(), equipment = new Set(), ports = new Set(), seen = new Set();
  const has = (c) => {
    const guests = (c.guests || []).filter(has).length > 0;
    if (!on(c) && !guests) return false;
    devices.add(c.mac);
    return true;
  };
  const walk = (n) => {
    if (seen.has(n.mac)) return equipment.has(n.mac);
    seen.add(n.mac);
    let any = false;
    for (const c of n.clients || []) if (has(c)) {
      any = true;
      if (c.wired && c.port != null) ports.add(`${n.mac}|${c.port}`);
    }
    for (const k of kids(n)) if (walk(k)) {
      any = true;
      if (k.uplink?.port != null) ports.add(`${n.mac}|${k.uplink.port}`);
    }
    if (any) equipment.add(n.mac);
    return any;
  };
  walk(root);
  return { devices, equipment, ports };
}

// One cable picked out on the map (UU-C-398). `picked`: "address|port", from either end of the cable,
// or "cable:id" for a cable without a known port. links: [{id, parent, port, own}], id = the equipment at
// the far end, own = its ports the cable goes into. A port with no cable to other equipment marks itself.
export function traceOf(links, picked) {
  if (!picked) return null;
  const end = (mac, port) => `${mac}|${port}`;
  const l = links.find((x) => picked === `cable:${x.id}` || (x.parent && x.port != null && end(x.parent, x.port) === picked) || x.own.some((p) => end(x.id, p) === picked));
  if (!l) return picked.startsWith("cable:") ? null : { cable: null, ports: new Set([picked]) };
  return { cable: l.id, ports: new Set([...(l.parent && l.port != null ? [end(l.parent, l.port)] : []), ...l.own.map((p) => end(l.id, p))]) };
}

// Loop protection on a port that has a link (UU-C-402): held = STP keeps it closed (a loop, or
// it is still checking), which is worth a look. "disabled" means STP isn't used on it.
export const stpHeld = (p) => Boolean(p.up && p.stp && !/^(forwarding|disabled)$/.test(p.stp));
export const stpText = (p) => !p.up || !p.stp || p.stp === "disabled" ? null : p.stp === "forwarding" ? `open${p.stpEdge ? ", edge" : ""}` : /listen|learn/.test(p.stp) ? "checking for a loop" : "blocked to stop a loop";
