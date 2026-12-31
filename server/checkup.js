// The check-up (UU-C-379): what is set up well and what isn't, in plain words. Advice only; NetLens
// changes nothing in UniFi. Pure, for tests/checkup.test.mjs.
//   level: "bad" fix it · "warn" worth a look · "ok" fine · "info" good to know
import { idle } from "./ruleorder.js";

const LEVEL = { bad: 0, warn: 1, info: 2, ok: 3 };
const GB = (n) => `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB`;

export function when(cron) {
  const [, , dom, , dow] = String(cron || "").split(/\s+/);
  if (!dow) return null;
  return dom !== "*" && dom !== "?" ? "monthly" : dow !== "*" && dow !== "?" ? "weekly" : "daily";
}

export function checkup({ cfg, firewall = null, devices = [], login = null, duplicates = [], notify = false, deviceAt = () => null }) {
  const out = [];
  const add = (area, level, id, title, text = "", fix = "") => out.push({ area, level, id, title, text, fix });
  if (!cfg) return { at: null, items: [], counts: {} };
  const nets = new Map((cfg.networks || []).map((n) => [n._id, n]));

  // ---- Wi-Fi names
  for (const w of (cfg.wlans || []).filter((x) => x.enabled)) {
    const on = `Wi-Fi “${w.name}”`;
    const where = "UniFi › Settings › WiFi";
    if (w.security === "open") {
      if (w.guest) add("wifi", "warn", `open-${w.id}`, `${on} has no password`, "It is a guest network, so anyone nearby can join it.", `${where}: set a password, unless that is what you want.`);
      else add("wifi", "bad", `open-${w.id}`, `${on} has no password`, "Anyone nearby can join your own network and see what is on it.", `${where}: set WPA2/WPA3 and a password.`);
    } else if (w.security === "wep" || w.wpaMode === "wpa1" || w.wpaMode === "auto") add("wifi", "bad", `old-${w.id}`, `${on} accepts old, broken security`, "WEP and the first WPA can be cracked from outside the house.", `${where}: choose WPA2 or WPA2/WPA3.`);
    else if (w.wpa3) add("wifi", "ok", `sec-${w.id}`, `${on} uses ${w.wpa3Only ? "WPA3" : "WPA2 and WPA3"}`);
    else add("wifi", "ok", `sec-${w.id}`, `${on} uses WPA2`, w.bands?.length === 1 && w.bands[0] === "2g" ? "Right for smart-home devices, which often can't do WPA3." : "WPA3 as well would be stronger, if your devices can do it.");
    if (w.hidden) add("wifi", "info", `hidden-${w.id}`, `${on} is hidden`, "That doesn't protect it, and phones that know it call out its name everywhere.");
    const net = nets.get(w.network);
    if (w.guest && !w.isolated && net && !net.isolated && net.purpose !== "guest") add("wifi", "warn", `guest-${w.id}`, `Guests on ${on} are not kept apart`, `They land on “${net.name}” with your own devices.`, "Give guests their own network, or turn on isolation for it.");
  }
  if (cfg.joins?.total) add("wifi", cfg.joins.ratio >= 95 ? "ok" : "warn", "joins", `UniFi counts ${cfg.joins.ratio}% of Wi-Fi joins as successful`, `${cfg.joins.total} joins in the last day, ${cfg.joins.failed || 0} failed. This is UniFi's own figure, next to NetLens's on the Wi-Fi page.`);
  const doing = (cfg.doctor || []).filter((d) => d.status && d.status !== "COMPLETED");
  if (cfg.doctor?.length) add("wifi", doing.length ? "info" : "ok", "doctor", doing.length ? `UniFi's Wi-Fi Doctor has ${doing.length} suggestion${doing.length === 1 ? "" : "s"} open` : "UniFi's Wi-Fi Doctor has nothing left to do", doing.length ? doing.map((d) => String(d.id).toLowerCase().replace(/_/g, " ")).join(", ") : `It went through ${cfg.doctor.length} points.`, doing.length ? "Look at Wi-Fi Doctor on UniFi's dashboard." : "");

  // ---- networks and addresses
  for (const n of (cfg.networks || []).filter((x) => x.enabled && x.dhcp && x.maxLeases)) {
    const share = n.leases / n.maxLeases;
    if (n.leases != null && share >= 0.8) add("network", share >= 0.95 ? "bad" : "warn", `pool-${n._id}`, `“${n.name}” is running out of addresses`, `${n.leases} of ${n.maxLeases} are handed out. When none is left, new devices can't join.`, "UniFi › Settings › Networks: make the DHCP range larger.");
  }
  for (const d of duplicates) add("network", "bad", `dup-${d.ip}`, `Two devices use the address ${d.ip}`, d.names.join(" and ") + ". Both will lose their connection now and then.", "Give one of them another fixed address.");
  if (!duplicates.length && (cfg.networks || []).length) add("network", "ok", "dup", "No two devices share an address");

  // ---- the gateway
  if (cfg.gateway) {
    if (cfg.gateway.upnp) add("gateway", "warn", "upnp", "Devices may open ports by themselves (UPnP)", `Game consoles use it; malware can too.${cfg.gateway.upnpSecure ? " Secure mode is on, so each device can open ports only to itself." : ""}`, "UniFi › Settings › Internet: turn UPnP off, unless a console or game needs it.");
    else add("gateway", "ok", "upnp", "Devices can't open ports by themselves (UPnP is off)");
  }
  const threat = firewall?.threat;
  if (threat) {
    const on = threat.mode && !/^(off|disabled)$/i.test(threat.mode);
    if (!on) add("gateway", "warn", "ips", "Intrusion prevention is off", "UniFi then doesn't look for known attacks.", "UniFi › Settings › CyberSecure: turn on Intrusion Prevention.");
    else if (/^ids/i.test(threat.mode)) add("gateway", "warn", "ips", "Intrusion prevention only reports", "It sees known attacks and lets them through.", "UniFi › Settings › CyberSecure: choose Notify and Block.");
    else add("gateway", "ok", "ips", "Intrusion prevention is on and blocks");
  }
  const forwards = (firewall?.portForwards || []).filter((p) => p.enabled !== false);
  const opened = firewall?.opened || [];
  if (opened.length) {
    const who = [...new Set(opened.map((o) => [deviceAt(o.to) || o.to, o.name].filter(Boolean).join(": ")))];
    add("gateway", "info", "opened", `Devices opened ${opened.length} port${opened.length === 1 ? "" : "s"} to the internet by themselves`, `${who.slice(0, 6).join(", ")}${who.length > 6 ? ` and ${who.length - 6} more` : ""}.`, "Protection › Firewall rules › Open ports shows who uses them.");
  }
  if (firewall?.portForwards) {
    if (forwards.length) add("gateway", "info", "forwards", `${forwards.length} port${forwards.length === 1 ? " is" : "s are"} open to the internet`, forwards.slice(0, 6).map((p) => p.name || p.port).filter(Boolean).join(", "), "Close those you no longer use; a VPN is safer.");
    else if (!opened.length) add("gateway", "ok", "forwards", "No ports are open to the internet");
    else add("gateway", "ok", "forwards", "You opened no ports to the internet yourself");
  }

  // Rules of yours that never get their turn (UU-C-395).
  const order = idle(firewall?.policies || []);
  for (const p of firewall?.policies || []) {
    const i = order.get(p.id);
    if (!i) continue;
    if (i.same) add("gateway", "info", `idle-${p.id}`, `Firewall rule “${p.name}” does nothing extra`, `“${i.by}” above it already ${i.action === "allow" ? "allows" : "blocks"} the same.`, "You can delete it.");
    else add("gateway", "warn", `idle-${p.id}`, `Firewall rule “${p.name}” never applies`, `“${i.by}” above it already ${i.action === "allow" ? "allows" : "blocks"} everything it is about.`, `UniFi › Settings › Policy Engine: move it above “${i.by}”, or delete it.`);
  }

  // ---- traffic sent through a VPN (UU-C-395)
  for (const l of vpnRoutes(firewall, nets)) {
    if (l.killSwitch) add("vpn", "ok", `leak-${l.id}`, `“${l.name}” stops when ${l.vpn} is down`, "Its kill switch is on, so the traffic should not use your normal line.");
    else add("vpn", "warn", `leak-${l.id}`, `“${l.name}” leaks when ${l.vpn} is down`, `${l.killSwitch === null ? "UniFi doesn't say whether its kill switch is on. Without it, t" : "Its kill switch is off: when the VPN drops, t"}he traffic goes out your normal line, with your own address.`, "UniFi › Settings › Policy Engine: open it and turn on Kill Switch.");
    if (l.off) add("vpn", l.killSwitch ? "info" : "warn", `leak-off-${l.id}`, `“${l.name}” points to ${l.vpn}, which is off`, l.killSwitch ? "Its traffic is stopped until you turn the VPN on." : "Its traffic uses your normal line now.");
  }

  // ---- the console
  // Two schedules (UU-C-389): the Network application's own, which the API key can read, and on a
  // UniFi OS console the whole console's, which it can't. So there this is never a fault.
  if (cfg.backup) {
    const often = when(cfg.backup.cron);
    const os = Boolean(cfg.console?.os);
    const other = "The console's own backup has a separate schedule, which NetLens can't read.";
    const look = "UniFi › Settings › Management: check that Automatic Backups is on.";
    if (!cfg.backup.on) add("console", os ? "info" : "bad", "backup", os ? "UniFi Network's own backup is off" : "UniFi makes no automatic backups", os ? other : "If the console fails, your whole setup is gone.", os ? look : "UniFi › Settings: turn on automatic backup.");
    else add("console", "ok", "backup", `UniFi Network backs itself up${often ? ` ${often}` : ""}`, os ? other : "", os ? look : "");
  }
  for (const s of cfg.storage || []) if (s.used / s.size >= 0.85) add("console", s.used / s.size >= 0.95 ? "bad" : "warn", `disk-${s.name}`, `The console's storage “${s.name}” is ${Math.round((s.used / s.size) * 100)}% full`, `${GB(s.used)} of ${GB(s.size)}.`);
  if (cfg.storage?.length && !out.some((x) => x.id.startsWith("disk-"))) add("console", "ok", "disk", "The console has storage to spare", cfg.storage.map((s) => `${s.name}: ${Math.round((s.used / s.size) * 100)}% used`).join(", "));
  if (cfg.console) add("console", cfg.console.update ? "warn" : "ok", "update", cfg.console.update ? "A UniFi Network update is waiting" : "UniFi Network is up to date", `Running ${cfg.console.version}${cfg.console.os ? `, UniFi OS ${cfg.console.os}` : ""}.`);
  const old = devices.filter((d) => d.upgradable), eol = devices.filter((d) => d.eol);
  if (old.length) add("console", "warn", "firmware", `Firmware updates are waiting for ${old.length} device${old.length === 1 ? "" : "s"}`, old.map((d) => d.name).join(", "));
  else if (devices.length) add("console", "ok", "firmware", "All UniFi equipment has the newest firmware");
  if (eol.length) add("console", "warn", "eol", `${eol.length} device${eol.length === 1 ? " gets" : "s get"} no more updates`, `${eol.map((d) => d.name).join(", ")}: UniFi lists the model as end of life.`, "Plan a replacement.");
  if (cfg.ssh) add("console", "info", "ssh", "Remote login to your equipment (SSH) is on", "Fine at home with a good password; off is safer when you don't use it.", "UniFi › Settings: type SSH in Search Settings.");
  if (cfg.snmp?.v2) add("console", "warn", "snmp", "SNMP v1/v2 is on", "It sends its password in the clear.", "Use version 3, or turn it off.");

  // ---- NetLens itself
  if (login === false) add("netlens", "info", "login", "NetLens has no login", "Anyone on your network can open it, and block devices with it.", "Settings › Login.");
  else if (login) add("netlens", "ok", "login", "NetLens asks for a password");
  add("netlens", notify ? "ok" : "info", "notify", notify ? "NetLens sends you messages" : "NetLens can't reach you when something happens", "", notify ? "" : "Alerts › Messages.");

  out.sort((a, b) => LEVEL[a.level] - LEVEL[b.level]);
  const counts = { bad: 0, warn: 0, info: 0, ok: 0 };
  for (const x of out) counts[x.level] += 1;
  return { at: cfg.at, items: out, counts };
}

// Traffic routes and Objects that send something through a VPN client.
export function vpnRoutes(fw, nets) {
  const all = [...(fw?.routes || []).map((r) => ({ id: r.id, name: r.name, enabled: r.enabled, via: r.via, killSwitch: r.killSwitch })), ...(fw?.objects || []).filter((o) => o.route).map((o) => ({ id: o.id, name: o.name, enabled: o.enabled, via: o.route.via, killSwitch: o.route.killSwitch ?? null }))];
  return all.filter((r) => r.enabled && nets.get(r.via)?.purpose === "vpn-client").map((r) => ({ ...r, name: r.name || "A traffic route", vpn: `“${nets.get(r.via).name || "the VPN"}”`, off: nets.get(r.via).enabled === false }));
}

// Two online devices with one address. A device seen on Wi-Fi and by cable, or a virtual machine
// sharing its server's address, keeps the same address on purpose: `same(a, b)` says so.
export function sameAddress(rows, same = () => false) {
  const by = new Map();
  for (const r of rows) if (r.ip) by.set(r.ip, [...(by.get(r.ip) || []), r]);
  return [...by].filter(([, l]) => l.length > 1 && !l.every((r) => same(l[0], r))).map(([ip, l]) => ({ ip, macs: l.map((r) => r.mac), names: l.map((r) => r.name) }));
}
