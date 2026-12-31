import { Agent, fetch } from "undici";
import * as db from "./db.js";
import { logError } from "./log.js";
import { recorder } from "./formats.js";

// What the answers look like, for each UniFi version (UU-C-392).
export const formats = recorder();

const agent = new Agent({ connect: { rejectUnauthorized: false } });

// Measured on a live UCG Fiber: a single busy 3-hour slice reports
// total_element_count=10000 over 10 pages (or_more=true). 6 pages was losing >=40%.
const FLOW_MAX_PAGES = 40;

function config() {
  return {
    host: db.getSetting("unifi_host", "192.168.1.1"),
    apiKey: db.getSetting("unifi_api_key", process.env.UNIFI_API_KEY),
    siteId: db.getSetting("unifi_site_id", process.env.UNIFI_SITE_ID),
    site: db.getSetting("unifi_site", "default"),
  };
}

async function request(path, { method = "GET", body } = {}) {
  // NETLENS_OFFLINE=1 means never talking to UniFi — enforced here, not only by not starting
  // the timers: a page asking for live data must not reach a console (UU-C-129).
  if (process.env.NETLENS_OFFLINE === "1") throw new Error("NetLens is offline (NETLENS_OFFLINE=1): UniFi is not contacted");
  const { host, apiKey } = config();
  const url = path.startsWith("http") ? path : `https://${host}${path}`;
  const res = await fetch(url, {
    method,
    dispatcher: agent,
    headers: {
      "X-API-KEY": apiKey,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text.slice(0, 400) };
    }
  }
  if (!res.ok) {
    const err = new Error(`UniFi ${res.status} ${method} ${path}`);
    err.status = res.status;
    err.body = json;
    formats.failure(method, path, res.status);
    logError("unifi", err, { status: res.status, method, path });
    throw err;
  }
  formats.answer(method, path, json);
  return json;
}

async function paginate(path, { limit = 200 } = {}) {
  const items = [];
  let offset = 0;
  let total = Infinity;
  while (offset < total) {
    const sep = path.includes("?") ? "&" : "?";
    const page = await request(`${path}${sep}offset=${offset}&limit=${limit}`);
    const data = page?.data ?? [];
    total = page?.totalCount ?? data.length;
    items.push(...data);
    if (!data.length) break;
    offset += data.length;
  }
  return items;
}

export function isBlocked(access) {
  if (!access || typeof access !== "object") return false;
  if (access.blocked === true) return true;
  const type = String(access.type || "").toUpperCase();
  return type.includes("BLOCK");
}

// The Integration API addresses a site by UUID. A fresh container (or a new key) does not
// know it, so it is looked up once from the site list — matching the Network site name,
// "default" unless set — and saved. UU-C-054.
async function resolveSiteId() {
  const { siteId, site } = config();
  if (siteId) return siteId;
  const sites = await paginate("/proxy/network/integration/v1/sites");
  const hit = sites.find((x) => x.internalReference === site) || sites[0];
  if (!hit?.id) throw new Error("UniFi returned no sites for this API key");
  db.setSetting("unifi_site_id", hit.id);
  return hit.id;
}

export async function listConnectedClients() {
  const siteId = await resolveSiteId();
  const rows = await paginate(`/proxy/network/integration/v1/sites/${siteId}/clients`);
  return rows.map((c) => ({
    id: c.id,
    name: c.name || c.macAddress,
    mac: (c.macAddress || "").toLowerCase(),
    ip: c.ipAddress || null,
    type: c.type || null,
    connectedAt: c.connectedAt || null,
    lastSeen: c.connectedAt ? Date.parse(c.connectedAt) : Date.now(),
    online: true,
    blocked: isBlocked(c.access),
    access: c.access || null,
  }));
}

export async function listDpiCatalog() {
  const [apps, cats] = await Promise.all([
    paginate("/proxy/network/integration/v1/dpi/applications"),
    paginate("/proxy/network/integration/v1/dpi/categories"),
  ]);
  return {
    apps: apps.map((a) => ({ id: Number(a.id), name: a.name })),
    cats: cats.map((c) => ({ id: Number(c.id), name: c.name })),
  };
}

// UniFi Network's major version (10, 11...). The traffic endpoint's window rules depend on it.
export async function getNetworkMajor() {
  const info = await request("/proxy/network/integration/v1/info");
  return parseInt(info?.applicationVersion, 10) || 0;
}

export async function getTraffic(startMs, endMs, mac) {
  const { site } = config();
  const qs = `start=${startMs}&end=${endMs}&includeUnidentified=true`;
  const path = mac
    ? `/proxy/network/v2/api/site/${site}/traffic/${encodeURIComponent(mac)}?${qs}&mac=${encodeURIComponent(mac)}`
    : `/proxy/network/v2/api/site/${site}/traffic?${qs}`;
  const json = await request(path);
  const rows = json?.client_usage_by_app || [];
  return rows.map((row) => ({
    client: {
      mac: (row.client?.mac || "").toLowerCase(),
      name: row.client?.name || row.client?.hostname || row.client?.mac,
      hostname: row.client?.hostname || null,
      wired: Boolean(row.client?.is_wired),
    },
    usage: (row.usage_by_app || []).map((u) => ({
      appId: Number(u.application),
      catId: Number(u.category),
      bytesRx: Number(u.bytes_received || 0),
      bytesTx: Number(u.bytes_transmitted || 0),
      totalBytes: Number(u.total_bytes || 0),
      activitySeconds: Number(u.activity_seconds || 0),
    })),
  }));
}

const FLOW_ARRAY_FIELDS = [
  "risk",
  "action",
  "direction",
  "protocol",
  "service",
  "source_mac",
  "source_ip",
  "source_host",
  "source_network_id",
  "destination_domain",
  "destination_ip",
  "destination_region",
  "policy",
  "policy_type",
  "source_port",
  "source_domain",
  "source_zone_id",
  "source_region",
  "destination_host",
  "destination_mac",
  "destination_port",
  "destination_network_id",
  "destination_zone_id",
  "in_network_id",
  "out_network_id",
  "next_ai_query",
  "except_for",
];

async function fetchFlowPages({ startMs, endMs, mac, maxPages, onTruncate, action, filter }) {
  const flows = [];
  let page = 0;
  let hasNext = true;
  let reported = null;
  while (hasNext && page < maxPages) {
    const body = Object.fromEntries(FLOW_ARRAY_FIELDS.map((k) => [k, []]));
    if (mac) body.source_mac = [mac];
    if (action) body.action = [action];
    if (filter) Object.assign(body, filter);
    body.timestampFrom = startMs;
    body.timestampTo = endMs;
    body.pageNumber = page;
    body.pageSize = 1000;
    body.search_text = "";
    body.skip_count = false;
    const { site } = config();
    const json = await request(`/proxy/network/v2/api/site/${site}/traffic-flows`, {
      method: "POST",
      body,
    });
    const data = json?.data || [];
    flows.push(...data);
    hasNext = Boolean(json?.has_next);
    if (reported == null && Number.isFinite(Number(json?.total_element_count))) {
      reported = Number(json.total_element_count);
    }
    page += 1;
    if (!data.length) break;
  }
  // Silence here used to hide real data loss: a busy 3-hour slice reports
  // total_element_count=10000 across 10 pages, and the old 6-page cap took 6000 of
  // them. UniFi returns newest-first, so what went missing was the oldest part of
  // the slice — whole playback sessions vanishing from the timeline.
  if (hasNext && onTruncate) onTruncate({ startMs, endMs, got: flows.length, reported });
  return flows;
}

// Connections started from the internet, to these ports (null = to any), newest first (UU-C-395).
export function getIncoming({ startMs, endMs, ports }) {
  return fetchFlowPages({ startMs, endMs, maxPages: 20, filter: { direction: ["incoming"], ...(ports?.length ? { destination_port: ports } : {}) }, onTruncate: ({ got }) => console.warn(`incoming connections: only the newest ${got} read`) });
}

// The connection record behind a security event (UU-C-071, UU-C-077). The System Log entry
// has only source, target and severity; the flow record of the same connection carries the
// rest — for an IPS hit an `ips` block (signature, id, category, UniFi's note), for a
// firewall block the policy — plus both ends and the traffic. Flows last ~4 days on the
// console, so this has to be read while they still exist. Narrow: a few minutes around the
// event, the source device's flows when its MAC is known.
export const SECURITY_DETAIL_VERSION = 2;
export async function findBlockedFlow({ ts, mac, srcIp, dstIp, ips = false }) {
  const flows = await fetchFlowPages({ startMs: Number(ts) - 180000, endMs: Number(ts) + 60000, mac: mac || undefined, maxPages: 10 });
  const candidates = flows.filter(
    (f) =>
      f &&
      (ips ? f.ips : f.action === "blocked") &&
      (!dstIp || f.destination?.ip === dstIp) &&
      (!srcIp || f.source?.ip === srcIp)
  );
  if (!candidates.length) return null;
  // The one closest in time to the event.
  const hit = candidates.reduce((best, f) => (Math.abs(Number(f.time || f.flow_start_time) - ts) < Math.abs(Number(best.time || best.flow_start_time) - ts) ? f : best));
  const policy = (hit.policies || []).find((p) => p?.type && p.type !== "FIREWALL") || (hit.policies || []).find((p) => p?.name) || {};
  const src = hit.source || {};
  const dst = hit.destination || {};
  const td = hit.traffic_data || {};
  const x = hit.ips || {};
  return {
    v: SECURITY_DETAIL_VERSION,
    time: Number(hit.time || hit.flow_start_time) || null,
    risk: hit.risk || null,
    action: hit.action || null,
    service: hit.service || null,
    protocol: hit.protocol || null,
    direction: hit.direction || null,
    policy: policy.name || null,
    policyType: policy.type || null,
    signature: x.signature || null,
    signatureId: Number(x.signature_id) || null,
    category: x.category_name || null,
    note: x.alarm_category_potential_risk || null,
    advanced: x.advanced_information || null,
    cve: x.relevant_cve || null,
    inNetwork: hit.in?.network_name || null,
    outNetwork: hit.out?.network_name || null,
    source: {
      name: src.client_name || null,
      ip: src.ip || null,
      mac: src.mac ? String(src.mac).toLowerCase() : null,
      hostname: src.host_name || null,
      manufacturer: src.client_oui || null,
      port: src.port ?? null,
      zone: src.zone_name || null,
      network: src.network_name || null,
      subnet: src.subnet || null,
      region: src.region || null,
    },
    destination: {
      name: dst.client_name || null,
      domain: (dst.domains || [])[0] || null,
      ip: dst.ip || null,
      port: dst.port ?? null,
      region: dst.region || null,
      zone: dst.zone_name || null,
      network: dst.network_name || null,
    },
    traffic: {
      durationMs: Number(hit.duration_milliseconds) || null,
      bytesTotal: Number(td.bytes_total) || null,
      bytesTx: Number(td.bytes_tx) || null,
      bytesRx: Number(td.bytes_rx) || null,
      packetsTotal: Number(td.packets_total) || null,
      packetsTx: Number(td.packets_tx) || null,
      packetsRx: Number(td.packets_rx) || null,
      count: Number(hit.count) || null,
    },
    // Kept flat for the list view.
    domain: (dst.domains || [])[0] || null,
    port: dst.port ?? null,
  };
}

// Raw UniFi flow objects carry ~40 fields; only these are ever read (classify.js
// hostsFromFlow / bytesFromFlow / timeFromFlow / annotateFlow, cache.js flowId).
// Projecting here keeps the cache an order of magnitude smaller on disk.
// Rule id -> current name, learned from the connection records (UU-C-185). The System Log keeps
// the name a rule had when it fired; its events carry the id ("<id>", or "obj_<id>_<n>" for an
// Object), so a renamed rule reads the same in both.
const policyNames = new Map(JSON.parse(db.getSetting("policy_names", "[]")));
// A UniFi update can give every rule a new id (Network 11: 24-hex ids became UUIDs). An id of a
// new form whose name only one id of another form has is that rule again: old id -> new id
// (setting `policy_aliases`), so its old events follow later renames (UU-C-237). Ids are never
// parsed or checked for a format.
const idShape = (id) => String(id).replace(/[0-9a-z]/gi, "x");
function aliasFor(id, name) {
  const same = [...policyNames].filter(([k, n]) => k !== id && n === name);
  const other = same.filter(([k]) => idShape(k) !== idShape(id));
  return same.length === 1 && other.length === 1 ? other[0][0] : null;
}
const policyAliases = new Map(JSON.parse(db.getSetting("policy_aliases", "[]")));
function addAlias(oldId, newId) {
  if (!oldId || policyAliases.get(oldId) === newId) return false;
  policyAliases.set(oldId, newId);
  return true;
}
// Rules learned before this change (the owner's Network 11 upgrade): paired once at start.
{
  let added = false;
  for (const [id, name] of policyNames) if (!policyAliases.has(id) && [...policyAliases.values()].indexOf(id) < 0) {
    const old = aliasFor(id, name);
    // The newer form is the one most ids have now.
    if (old && [...policyNames.keys()].filter((k) => idShape(k) === idShape(id)).length >= [...policyNames.keys()].filter((k) => idShape(k) === idShape(old)).length) added = addAlias(old, id) || added;
  }
  if (added) db.setSetting("policy_aliases", JSON.stringify([...policyAliases]));
}
function learnPolicyNames(all) {
  let changed = false;
  for (const p of all) {
    if (p.id && p.name && !policyNames.has(p.id) && addAlias(aliasFor(p.id, p.name), p.id)) db.setSetting("policy_aliases", JSON.stringify([...policyAliases]));
    if (p.id && p.name && policyNames.get(p.id) !== p.name) {
      // Blocks stored under the old name show the new one.
      const old = policyNames.get(p.id);
      if (old) db.setSetting("policy_renames", JSON.stringify([...new Map([...JSON.parse(db.getSetting("policy_renames", "[]")), [old, p.name]])]));
      policyNames.set(p.id, p.name);
      changed = true;
    }
  }
  // Rare: a new rule, or a rename.
  if (changed) {
    db.setSetting("policy_names", JSON.stringify([...policyNames]));
  }
}

// Which rule decided a connection (UU-C-148): the rules' own names ("Ad Blocking", "Kids Wi-Fi
// Blocks"); bare type labels (FIREWALL) only when no rule is named. CONNTRACK is just "an
// allowed, tracked connection".
function policyOf(flow) {
  const all = (flow.policies || []).filter(Boolean);
  learnPolicyNames(all);
  const not = (v) => v && !/^CONNTRACK$/i.test(v);
  const named = all.map((p) => p.name).filter(not);
  const list = named.length ? named : all.map((p) => p.internal_type || p.type).filter(not);
  if (list.length) return [...new Set(list)].join(" + ");
  // Blocked with only connection tracking behind it: UniFi's built-in invalid-traffic rule.
  return flow.action === "blocked" && all.length ? "Block Invalid Traffic" : null;
}

// Blocked connections in a window with their rule (UU-C-152), to name blocks stored before
// rule names were kept. The console keeps flows ~4 days.
export async function getBlockedFlows({ startMs, endMs }) {
  const flows = await fetchFlowPages({ startMs, endMs, action: "blocked", maxPages: 20 });
  return flows.map((f) => ({ id: f.id, t: Number(f.flow_start_time || f.time || 0), mac: String(f.source?.mac || "").toLowerCase(), policy: policyOf(f) }));
}

function slimFlow(flow) {
  let dest = flow.destination || {};
  let inbound = false;
  // From outside to a device, UniFi names the device on both ends; the other end is then the
  // source address (UU-C-183).
  const sip = String(flow.source?.ip || "");
  if (dest.mac && dest.mac === flow.source?.mac && /^\d{1,3}(\.\d{1,3}){3}$/.test(sip) && !/^(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(sip)) {
    dest = { host_name: sip };
    inbound = true;
  }
  const td = flow.traffic_data || {};
  const destination = {};
  if (dest.host_name != null) destination.host_name = dest.host_name;
  if (dest.client_name != null) destination.client_name = dest.client_name;
  if (dest.id != null) destination.id = dest.id;
  if (Array.isArray(dest.domains) && dest.domains.length) destination.domains = dest.domains;
  // The source is the outside address here, so what it sent is what the device received; turned
  // round so that the record reads as if the device had started it (UU-C-191).
  const rx = Number((inbound ? td.bytes_tx : td.bytes_rx) || 0);
  const tx = Number((inbound ? td.bytes_rx : td.bytes_tx) || 0);
  const start = Number(flow.flow_start_time || flow.time || 0);
  const end = Number(flow.flow_end_time || 0) || start + Number(flow.duration_milliseconds || 0);
  const slim = {
    flow_start_time: start,
    // UniFi reports how long the flow lasted; dropping it made every single-flow session
    // render as "0s" even when it moved 2.38 GB.
    flow_end_time: Math.max(start, end),
    source: { mac: String(flow.source?.mac || "").toLowerCase() },
    destination,
    traffic_data: { bytes_total: Number(td.bytes_total ?? rx + tx), bytes_rx: rx, bytes_tx: tx },
  };
  if (flow.id != null) slim.id = flow.id;
  if (flow.service) slim.service = flow.service;
  if (flow.action) slim.action = flow.action;
  const policy = policyOf(flow);
  if (policy) slim.policy = policy;
  return slim;
}

export async function getTrafficFlows({ startMs, endMs, mac } = {}) {
  const span = Math.max(0, Number(endMs) - Number(startMs));
  const sliceMs = mac || span <= 3 * 3600000 ? span || 1 : 3 * 3600000;
  // A 3-hour slice can genuinely hold 10k+ flows. The cap is a runaway guard, not a
  // budget — set it well above what a real slice needs, and shout if it is ever hit.
  const maxPages = FLOW_MAX_PAGES;
  const flows = [];
  const seen = new Set();
  let truncated = 0;
  for (let t = Number(startMs); t < Number(endMs); t += sliceMs) {
    const chunk = await fetchFlowPages({
      startMs: t,
      endMs: Math.min(t + sliceMs, Number(endMs)),
      mac,
      maxPages,
      onTruncate: ({ startMs: a, endMs: b, got, reported }) => {
        truncated += 1;
        console.warn(
          `flows TRUNCATED ${new Date(a).toISOString()}..${new Date(b).toISOString()} ` +
            `got=${got}${reported != null ? ` of >=${reported}` : ""} (hit ${maxPages}-page cap, has_next still true)`
        );
      },
    });
    for (const flow of chunk) {
      const id =
        flow.id ||
        `${flow.flow_start_time}|${flow.source?.mac}|${flow.destination?.host_name}|${flow.traffic_data?.bytes_total}`;
      if (seen.has(id)) continue;
      seen.add(id);
      flows.push(slimFlow(flow));
    }
  }
  if (truncated) {
    console.warn(`flows: ${truncated} slice(s) truncated in this fetch — timeline will be incomplete`);
  }
  return flows;
}

// The Network app's own System Log (the Logs page): client connects, disconnects and roams,
// threats blocked, admin changes, WAN alerts. Kept by the console for its "Data Retention"
// setting (90 days here — the oldest entry on 2026-10-05 was Jul 7), unlike flows (~4 days)
// and DPI (7 days). Paged; newest first. UU-C-051.
export async function getSystemLog({ startMs, endMs, pageSize = 500, maxPages = 200 } = {}) {
  const { site } = config();
  const out = [];
  for (let page = 0; page < maxPages; page += 1) {
    const json = await request(`/proxy/network/v2/api/site/${site}/system-log/all`, {
      method: "POST",
      body: { timestampFrom: Number(startMs), timestampTo: Number(endMs), pageSize, pageNumber: page },
    });
    const data = json?.data || [];
    for (const e of data) out.push(e);
    if (!data.length || page + 1 >= Number(json?.total_page_count || 0)) break;
  }
  return out;
}

// Wi-Fi join attempts per client (UU-C-146): the Network app's own wifi-connectivity view —
// each attempt's access point, result (SUCCESS, AUTHENTICATION_FAILURE, DNS_TIMEOUT…) and join
// latency in microseconds. The console keeps about two days.
export async function getWifiConnectivity({ startMs, endMs }) {
  const { site } = config();
  return request(`/proxy/network/v2/api/site/${site}/wifi-connectivity?start=${Number(startMs)}&end=${Number(endMs)}`);
}

// Live state for Wi-Fi quality, equipment health and the WAN strip (UU-C-056). These are
// the Network app's own endpoints; on Network 10.6.106 stat/sta, stat/device and
// stat/health answer with the API key (stat/event and stat/alarm do not).
async function siteStat(name) {
  const { site } = config();
  const json = await request(`/proxy/network/api/s/${site}/stat/${name}`);
  return json?.data || [];
}

export const getStations = () => siteStat("sta");
export const getDevices = () => siteStat("device");
export const getHealth = () => siteStat("health");
// Wi-Fi networks the access points heard around them in the last `hours` (UU-C-239): UniFi's
// neighbouring ("rogue") access point list, one row per radio and the access point that heard
// it, with signal, band, channel, width and security.
export const getNearbyNetworks = (hours = 24) => siteStat(`rogueap?within=${Number(hours)}`);
// Each access point's last RF scan (UU-C-241): utilization of every channel per radio, as UniFi's
// nightly scan (or one run by hand) left it. Reading it never starts a scan.
export const getRfScans = () => siteStat("spectrum-scan");
// Zone-based firewall (UU-C-270): every policy (yours and UniFi's built-in ones) and the zones.
// Read only; the Integration API's list is paged and leaves out details, so the v2 one is used.
export async function getFirewallPolicies() {
  const { site } = config();
  return request(`/proxy/network/v2/api/site/${site}/firewall-policies`);
}
export async function getFirewallZones() {
  const { site } = config();
  return request(`/proxy/network/v2/api/site/${site}/firewall/zone`);
}
// The rest of the Policy Engine (UU-C-270), read only, for Protection › Firewall rules: speed
// rules (QoS), Objects, port forwards, NAT, traffic routes (policy routing), the older traffic
// rules and switch ACLs. Each is a plain list; an answer UniFi does not have reads as null.
export async function getPolicyList(kind) {
  const { site, siteId } = config();
  const path = {
    qos: `/proxy/network/v2/api/site/${site}/qos-rules`,
    objects: `/proxy/network/v2/api/site/${site}/object-oriented-network-configs`,
    nat: `/proxy/network/v2/api/site/${site}/nat`,
    routes: `/proxy/network/v2/api/site/${site}/trafficroutes`,
    trafficRules: `/proxy/network/v2/api/site/${site}/trafficrules`,
    portForwards: `/proxy/network/api/s/${site}/rest/portforward`,
    // What is open now, also what devices opened by themselves (UU-C-395).
    opened: `/proxy/network/api/s/${site}/stat/portforward`,
    acl: siteId ? `/proxy/network/integration/v1/sites/${siteId}/acl-rules` : null,
  }[kind];
  if (!path) return null;
  const json = await request(path);
  return Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : null;
}
// Network 11 extras (UU-C-289), read only. The internet lines and which one carries traffic
// ({ wan_interfaces: [{ name, state: ACTIVE | BACKUP | …, wan_networkgroup }] }).
export async function getWanLines() {
  const { site } = config();
  const json = await request(`/proxy/network/v2/api/site/${site}/wan/load-balancing/status`);
  return Array.isArray(json?.wan_interfaces) ? json.wan_interfaces : null;
}
// Channel AI's view of the access points: which of our own radios hear each other, how loud.
export async function getRadioAi() {
  const { site } = config();
  return request(`/proxy/network/v2/api/site/${site}/radio-ai/isolation-matrix`);
}
// Scheduled tasks (Channel AI's nightly run is one).
export async function getScheduleTasks() {
  const { site } = config();
  const json = await request(`/proxy/network/api/s/${site}/rest/scheduletask`);
  return json?.data || [];
}
// Threat protection (IPS, ad blocking, DNS filtering, honeypot). The answer also holds a
// licence token: callers keep only the fields they show.
export async function getThreatSettings() {
  const { site } = config();
  const json = await request(`/proxy/network/api/s/${site}/get/setting/ips`);
  return json?.data?.[0] || null;
}
// Local DNS records and content filters (UU-C-270), shown with the firewall rules.
export async function getDnsRecords() {
  const { site } = config();
  return request(`/proxy/network/v2/api/site/${site}/static-dns`);
}
export async function getContentFilters() {
  const { site } = config();
  return request(`/proxy/network/v2/api/site/${site}/content-filtering`);
}
// The site's networks (UU-C-248): name, VLAN and subnet, to name the network a device was on.
export async function getNetworks() {
  const { site } = config();
  const json = await request(`/proxy/network/api/s/${site}/rest/networkconf`);
  return json?.data || [];
}

// Versions (UU-C-229). stat/sysinfo has the Network application's version, the one before it
// and the console's UniFi OS version (console_display_version). The Integration API's device
// list has the model names UniFi shows ("U7-Pro-Wall") where stat/device has codes ("U7PIW").
// Set-up and VPN reads (UU-C-378, UU-C-379). Several answers hold passwords and keys: only
// server/netconfig.js and server/vpn.js may use them, and they keep named fields.
const listOf = (j) => (Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : []);
const v2 = async (path) => request(`/proxy/network/v2/api/site/${config().site}/${path}`);
export async function getWlans() {
  const { site } = config();
  return listOf(await request(`/proxy/network/api/s/${site}/rest/wlanconf`));
}
export async function getSettingSections() {
  const { site } = config();
  return listOf(await request(`/proxy/network/api/s/${site}/rest/setting`));
}
export const getLanUse = async () => listOf(await v2("lan/enriched-configuration"));
export const getDashboard = () => v2("aggregated-dashboard?historySeconds=86400");
export const getSdwan = async () => listOf(await v2("magicsitetositevpn/configs"));
// People connected through a VPN are clients of type VPN or TELEPORT; tunnels have their own list.
export const getClientsV2 = async () => listOf(await v2("clients/active"));
export async function getVpnConnections() {
  const j = await v2("vpn/connections");
  return Array.isArray(j?.connections) ? j.connections : listOf(j);
}

// Who may log in to a VPN server (UU-C-395). Both answers hold keys or passwords: only vpn.js may use them.
export const getWireguardUsers = async () => listOf(await v2("wireguard/users"));
export async function getRadiusUsers() {
  return listOf(await request(`/proxy/network/api/s/${config().site}/rest/account`));
}
// Network 11's own list of its statistics: [{ name, keys, values, nested }] (UU-C-395).
export const getStatSchemas = () => request("/proxy/network/v2/api/stats/schemas");

export async function getSysinfo() {
  return (await siteStat("sysinfo"))[0] || null;
}
export async function listIntegrationDevices() {
  const { siteId } = config();
  return paginate(`/proxy/network/integration/v1/sites/${siteId}/devices`);
}
// One schema of Network 11's statistics engine, for the period before endMs (UU-C-231). WEEK
// gives hourly buckets over 7 days (DAY: 5 minutes over a day; MONTH: 8 hours, not aligned to
// local midnight). Each row is one client: { siteId, clientId (its MAC), series: [...] }.
export async function getStatsSeries(schema, period, endMs) {
  const r = await request(`/proxy/network/v2/api/stats/recent/series?schema=${encodeURIComponent(schema)}&period=${period}&end=${Number(endMs)}`);
  return Array.isArray(r) ? r : [];
}

// "MODERN" on Network 11 (the new statistics engine; stat/report/* is always empty there),
// "LEGACY" before it. Network 10 has no such endpoint: anything but MODERN counts as legacy.
export async function getStatsSource() {
  try {
    const r = await request("/proxy/network/v2/api/stats/source");
    return typeof r === "string" ? r : r?.source || r?.raw || "LEGACY";
  } catch (err) {
    if (err.status === 404 || err.status === 400) return "LEGACY";
    throw err;
  }
}

// Per-device daily totals (UU-C-057). UniFi keeps its daily scale for 90 days (stat/sysinfo:
// data_retention_time_in_hours_for_daily_scale = 2160), far longer than the 7 days of
// hourly DPI. One number per device per day, internet traffic only, buckets at local
// midnight — measured equal to the app's DPI per device within 0-10% for most devices.
export async function getDailyUser(startMs, endMs) {
  const { site } = config();
  const json = await request(`/proxy/network/api/s/${site}/stat/report/daily.user`, {
    method: "POST",
    body: { attrs: ["time", "rx_bytes", "tx_bytes"], start: Number(startMs), end: Number(endMs) },
  });
  return json?.data || [];
}

// Speed tests (UU-C-385): the results, and starting one as UniFi's own app does.
export async function getSpeedTests() {
  const json = await request(`/proxy/network/v2/api/site/${config().site}/speedtest`);
  return json?.data || [];
}
export async function startSpeedTest(ifname) {
  const json = await request(`/proxy/network/api/s/${config().site}/cmd/devmgr/speedtest`, { method: "POST", body: ifname ? { interface_name: ifname } : {} });
  if (json?.meta?.rc && json.meta.rc !== "ok") throw new Error(`UniFi refused the test: ${json.meta.msg || json.meta.rc}`);
}

// Blocking does NOT live in the Integration API. Asked to block, that endpoint answers
// (verified on Network 10.6.106):
//   Invalid $.action value 'BLOCK'
//   (valid values: 'AUTHORIZE_GUEST_ACCESS', 'UNAUTHORIZE_GUEST_ACCESS')
// so the previous implementation could never have worked — it 400'd every time. The
// Network application's own API does support it, authenticates with the same API key,
// and is keyed by MAC rather than the Integration client id.
export async function setClientBlocked(mac, blocked) {
  const { site } = config();
  const json = await request(`/proxy/network/api/s/${site}/cmd/stamgr`, {
    method: "POST",
    body: { cmd: blocked ? "block-sta" : "unblock-sta", mac: String(mac).toLowerCase() },
  });
  // This API reports failure in the body with a 200, so check it rather than trusting
  // the status code.
  if (json?.meta?.rc && json.meta.rc !== "ok") {
    const err = new Error(`UniFi ${json.meta.rc}: ${json.meta.msg || "command rejected"}`);
    err.body = json;
    throw err;
  }
  return { ok: true, blocked: Boolean(json?.data?.[0]?.blocked ?? blocked) };
}

// Every client UniFi has ever seen, offline ones included (name, hostname, last_ip,
// fixed_ip, blocked). Used for blocking state and for naming local destinations.
// The console's fingerprint names (UU-C-293): dev_type_ids, family_ids, dev_ids. ~0.9 MB, read weekly.
export async function getFingerprints() {
  return request(`/proxy/network/v2/api/fingerprint_devices/0`);
}

export async function getKnownClients() {
  const { site } = config();
  const json = await request(`/proxy/network/api/s/${site}/rest/user`);
  return json?.data || [];
}

// Renames a client in the console — the same as renaming it in the UniFi app (UU-C-118).
// Known clients are updated by id; a MAC UniFi has no record for is created with the name.
// An empty name clears it. The classic API answers 200 with meta.rc "error" on refusal.
export async function setClientName(mac, name) {
  const { site } = config();
  const m = String(mac).toLowerCase();
  const user = (await getKnownClients()).find((u) => String(u.mac || "").toLowerCase() === m);
  const json = user?._id
    ? await request(`/proxy/network/api/s/${site}/rest/user/${user._id}`, { method: "PUT", body: { name } })
    : await request(`/proxy/network/api/s/${site}/rest/user`, { method: "POST", body: { mac: m, name } });
  if (json?.meta?.rc && json.meta.rc !== "ok") throw new Error(`UniFi refused the rename: ${json.meta.msg || json.meta.rc}`);
  return json?.data?.[0] || null;
}

// Blocked state for every known client, not just the connected ones — a blocked device
// usually is not associated, so it would be missing from the active list.
export async function listBlockedMacs() {
  const out = new Set();
  for (const u of await getKnownClients()) {
    if (u?.blocked && u.mac) out.add(String(u.mac).toLowerCase());
  }
  return out;
}
