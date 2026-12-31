// How the network is set up (UU-C-379), read hourly: Wi-Fi names, networks, address ranges, and the
// console's own settings that the check-up looks at. Only the fields named here are kept: UniFi's
// answers also hold Wi-Fi passwords and keys, which never leave this function.
import * as db from "./db.js";
import * as unifi from "./unifi.js";

const HOUR = 3600e3;
const bool = (v) => v === true;
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function keep({ wlans = [], networks = [], settings = [], lan = [], sysinfo = null, gateway = null, dashboard = null, users = [], sdwan = [], at }) {
  const set = (key) => settings.find((s) => s?.key === key) || null;
  const usg = set("usg"), mgmt = set("mgmt"), snmp = set("snmp"), sup = set("super_mgmt"), speed = set("auto_speedtest");
  const mdns = set("mdns"), apart = set("global_switch")?.acl_device_isolation || [];
  const leases = new Map(lan.map((l) => [l?.configuration?._id, l?.statistics]));
  return {
    at,
    wlans: wlans.map((w) => ({
      id: w._id, name: w.name || "", enabled: w.enabled !== false, security: w.security || null, wpaMode: w.wpa_mode || null,
      wpa3: bool(w.wpa3_support), wpa3Only: bool(w.wpa3_support) && !bool(w.wpa3_transition), pmf: w.pmf_mode || null,
      guest: bool(w.is_guest), hidden: bool(w.hide_ssid), isolated: bool(w.l2_isolation), bands: w.wlan_bands || [], network: w.networkconf_id || null,
    })),
    networks: networks.map((n) => ({
      _id: n._id, name: n.name || "", purpose: n.purpose || null, vpn_type: n.vpn_type || null, enabled: n.enabled !== false, vlan: num(n.vlan) || 1, subnet: n.ip_subnet || null,
      dhcp: bool(n.dhcpd_enabled), from: n.dhcpd_start || null, to: n.dhcpd_stop || null, isolated: bool(n.network_isolation_enabled), internet: n.internet_access_enabled !== false,
      zone: n.firewall_zone_id || null, deviceIsolation: apart.includes(n._id),
      // UniFi keeps the addresses typed in earlier also while the setting is off: null = the gateway.
      dns: bool(n.dhcpd_dns_enabled) ? [n.dhcpd_dns_1, n.dhcpd_dns_2, n.dhcpd_dns_3, n.dhcpd_dns_4].filter(Boolean) : null,
      // Finding devices on other networks (casting, printers): one setting for all networks since Network 9.
      mdns: mdns?.enabled_for ? mdns.enabled_for === "all" || (mdns.enabled_for_network_ids || []).includes(n._id) : n.mdns_enabled == null ? null : bool(n.mdns_enabled),
      leases: num(leases.get(n._id)?.dhcp_active_leases), maxLeases: num(leases.get(n._id)?.dhcp_max_leases),
    })),
    reserved: users.filter((u) => u?.use_fixedip && u.fixed_ip && u.mac).map((u) => ({ mac: String(u.mac).toLowerCase(), ip: u.fixed_ip, name: u.name || u.hostname || null })),
    gateway: usg ? { upnp: bool(usg.upnp_enabled), upnpSecure: usg.upnp_secure_mode !== false } : null,
    ssh: mgmt ? bool(mgmt.x_ssh_enabled) : null,
    autoUpgrade: mgmt ? bool(mgmt.auto_upgrade) : null,
    snmp: snmp ? { v2: bool(snmp.enabled), v3: bool(snmp.enabledV3) } : null,
    teleport: bool(set("teleport")?.enabled),
    sdwan: sdwan.map((s) => ({ id: s.id || s._id || null, name: s.name || null, enabled: s.enabled !== false })),
    backup: sup ? { on: bool(sup.autobackup_enabled), cron: sup.autobackup_cron_expr || null } : null,
    speedtest: speed ? bool(speed.enabled) : null,
    console: sysinfo ? { version: sysinfo.version || null, os: sysinfo.console_display_version || null, update: sysinfo.update_available === true } : null,
    storage: (gateway?.storage || []).filter((s) => num(s.size) > 0 && s.mount_point !== "/tmp").map((s) => ({ name: s.name || s.mount_point, size: num(s.size), used: num(s.used) })),
    // UniFi's own count of Wi-Fi joins and its Wi-Fi Doctor, over the last day.
    joins: (() => {
      const a = (dashboard?.wifi_connectivity?.radio_connectivity || []).find((r) => r.radio_filter === "all")?.attempts;
      return a ? { total: num(a.total_attempts), failed: num(a.failed_client_connections), ratio: num(a.success_ratio) } : null;
    })(),
    doctor: (dashboard?.wifi_doctor?.actions || []).map((a) => ({ id: a.id, status: a.optimization_status || null })),
  };
}

export const state = { at: 0, error: null };
export async function refresh({ force = false, now = Date.now() } = {}) {
  if (!force && now - state.at < HOUR) return stored();
  const get = (p, none = []) => p.catch(() => none);
  try {
    // The networks must answer; the rest is left out where a console does not have it.
    const networks = await unifi.getNetworks();
    const [wlans, settings, lan, sysinfo, devices, dashboard, users, sdwan] = await Promise.all([
      get(unifi.getWlans()), get(unifi.getSettingSections()), get(unifi.getLanUse()), get(unifi.getSysinfo(), null), get(unifi.getDevices()), get(unifi.getDashboard(), null), get(unifi.getKnownClients()), get(unifi.getSdwan()),
    ]);
    const cfg = keep({ wlans, networks, settings, lan, sysinfo, gateway: devices.find((d) => /udm|ugw|uxg/.test(d.type || "")), dashboard, users, sdwan, at: now });
    db.setSetting("netconfig", JSON.stringify(cfg));
    Object.assign(state, { at: now, error: null });
    return cfg;
  } catch (err) {
    state.error = err.message;
    return stored();
  }
}
export function stored() {
  try {
    return JSON.parse(db.getSetting("netconfig", "null"));
  } catch {
    return null;
  }
}
