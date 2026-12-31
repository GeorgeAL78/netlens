// Data and devices per network and per Wi-Fi name, and who has which address (UU-C-380). Pure, for
// tests/netsummary.test.mjs. A device counts, for each day, where it was in most of that day's
// readings (a day without readings: where it was on most other days), so the parts add up to the
// same total as Activity › Apps.
export const WIRED = "By cable";

// `perDay`: [{ dayKey, traffic }]; `placesOf(dayKey)`: [{ mac, essid, wired, ip, n }]; `netOf(ip)` → name.
export function byPlace(perDay, placesOf, netOf) {
  const all = new Map();
  const count = (map, p, net, w) => {
    const b = map.get(p.mac) || { net: new Map(), wifi: new Map() };
    if (net) b.net.set(net, (b.net.get(net) || 0) + p.n);
    if (w) b.wifi.set(w, (b.wifi.get(w) || 0) + p.n);
    map.set(p.mac, b);
  };
  const places = perDay.map((day) => {
    const best = new Map(); // mac -> { net: Map(name -> readings), wifi: Map(...) }
    for (const p of placesOf(day.dayKey)) for (const map of [best, all]) count(map, p, p.ip ? netOf(p.ip) : null, p.wired ? WIRED : p.essid);
    return best;
  });
  const nets = new Map(), wifi = new Map(), total = { down: 0, up: 0 };
  const add = (map, name, mac, down, up) => {
    const r = map.get(name) || { name, down: 0, up: 0, macs: new Set() };
    r.down += down;
    r.up += up;
    r.macs.add(mac);
    map.set(name, r);
  };
  for (const [i, day] of perDay.entries()) {
    const most = (m) => (m?.size ? [...m].sort((a, b) => b[1] - a[1])[0][0] : null);
    for (const c of day.traffic) {
      const mac = String(c.client?.mac || "").toLowerCase();
      let down = 0, up = 0;
      for (const u of c.usage) {
        down += u.bytesRx || 0;
        up += u.bytesTx || 0;
      }
      if (!mac || !(down + up)) continue;
      total.down += down;
      total.up += up;
      const b = places[i].get(mac), other = all.get(mac);
      add(nets, most(b?.net) || most(other?.net), mac, down, up);
      add(wifi, most(b?.wifi) || most(other?.wifi), mac, down, up);
    }
  }
  const list = (map) => [...map.values()].map(({ macs, ...r }) => ({ ...r, devices: macs.size, bytes: r.down + r.up })).sort((a, b) => b.bytes - a.bytes);
  return { networks: list(nets), wifi: list(wifi), total: { ...total, bytes: total.down + total.up } };
}

export const ipNum = (ip) => (/^\d+\.\d+\.\d+\.\d+$/.test(ip || "") ? String(ip).split(".").reduce((n, x) => n * 256 + Number(x), 0) : null);
export function inSubnet(ip, subnet) {
  const [base, bits] = String(subnet || "").split("/");
  const a = ipNum(ip), b = ipNum(base);
  if (a == null || b == null || !(Number(bits) >= 1 && Number(bits) <= 32)) return false;
  const size = 2 ** (32 - Number(bits));
  return Math.floor(a / size) === Math.floor(b / size);
}

// One network's addresses: devices online now, and reservations of devices that are not.
//   how: "reserved" always the same · "auto" handed out · "own" set on the device itself
export function addresses(net, online, reserved, nameOf) {
  const keep = new Map(reserved.map((r) => [r.mac, r]));
  const from = ipNum(net.from), to = ipNum(net.to);
  const rows = online
    .filter((d) => inSubnet(d.ip, net.subnet))
    .map((d) => {
      const r = keep.get(d.mac), n = ipNum(d.ip);
      const how = r?.ip === d.ip ? "reserved" : net.dhcp && from != null && (n < from || n > to) ? "own" : net.dhcp ? "auto" : "own";
      return { mac: d.mac, name: nameOf(d.mac), ip: d.ip, how, online: true, wants: r && r.ip !== d.ip ? r.ip : null };
    });
  const seen = new Set(rows.map((r) => r.mac));
  for (const r of reserved) if (!seen.has(r.mac) && inSubnet(r.ip, net.subnet)) rows.push({ mac: r.mac, name: nameOf(r.mac) || r.name, ip: r.ip, how: "reserved", online: false, wants: null });
  return rows.sort((a, b) => ipNum(a.ip) - ipNum(b.ip));
}
