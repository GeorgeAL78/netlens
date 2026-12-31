// What each UniFi Network version answers with (UU-C-392): the field names and kinds of its
// answers, never a value. UniFi changes its answers without saying so; when a new version leaves
// out a field NetLens uses, Overview says it within hours instead of when figures look wrong.
//
// Pure (no database, no UniFi), so tests/formats.test.mjs can check it.

const ITEMS = 40; // of a list, enough to know its fields
const AGAIN_MS = 10 * 60e3; // one endpoint is looked at no more often than this
const KEEP = 4; // versions
const READS = 3; // answers before a missing field counts
const HOUR = 3600e3;

// Lists whose items are of different kinds: compared kind by kind.
const KIND = [[/\/stat\/device$/, (x) => x.type], [/\/rest\/setting$/, (x) => x.key], [/\/stat\/sta$/, (x) => (x.is_wired ? "wired" : "wifi")]];

// The fields NetLens cannot do without, and what they are for.
const use = (prefix, what, ...fields) => Object.fromEntries(fields.map((f) => [prefix + f, what]));
export const NEEDS = {
  "GET /v2/api/site/*/traffic": use("client_usage_by_app[].", "data per device and app", "client.mac", "usage_by_app[].application", "usage_by_app[].category", "usage_by_app[].bytes_received", "usage_by_app[].bytes_transmitted"),
  "POST /v2/api/site/*/traffic-flows": use("data[].", "connections and sites", "source.mac", "destination", "action", "time", "traffic_data.bytes_total"),
  "POST /v2/api/site/*/system-log/all": use("data[].", "events (roams, blocks, new devices)", "key", "timestamp", "message_raw", "parameters"),
  "GET /integration/v1/sites/*/clients": use("data[].", "which devices are online", "macAddress"),
  "GET /api/s/*/stat/sta": { ...use("data[wifi].", "Wi-Fi signal and access point", "mac", "ap_mac", "radio", "channel", "signal", "tx_rate", "rx_rate"), ...use("data[wired].", "wired devices", "mac") },
  "GET /api/s/*/stat/device": {
    ...use("data[uap].", "access points and their radios", "mac", "state", "uptime", "radio_table[].radio", "radio_table[].ht", "radio_table_stats[].radio", "radio_table_stats[].cu_total"),
    ...use("data[usw].", "switches and their ports", "mac", "state", "uptime", "port_table[].port_idx", "port_table[].up", "port_table[].speed", "port_table[].rx_bytes", "port_table[].tx_bytes"),
    ...use("data[udm].", "the gateway", "mac", "state", "uptime"),
  },
  "GET /v2/api/stats/recent/series?wanTrafficBySiteByClient": use("[].", "daily totals per device", "clientId", "series[].timestamp", "series[].duration", "series[].rxApplicationBytes", "series[].txApplicationBytes", "series[].rxOtherBytes", "series[].txOtherBytes"),
  "GET /v2/api/stats/recent/series?wanBySite": use("[].series[].", "the internet line's history", "timestamp", "rxBytes", "txBytes", "avgLatencyMs"),
  "GET /v2/api/site/*/wan/load-balancing/status": use("wan_interfaces[].", "which internet line is in use", "state", "wan_networkgroup"),
  "GET /v2/api/site/*/firewall-policies": use("[].", "firewall rules", "name", "action", "source", "destination"),
  "GET /api/s/*/rest/user": use("data[].", "known devices", "mac", "first_seen"),
};

// "GET /api/s/*/stat/sta": without the console's address, site, ids, MACs and times.
export function endpointOf(method, path) {
  const [p, q = ""] = String(path).replace(/^https?:\/\/[^/]+/, "").replace(/^\/proxy\/network/, "").split("?");
  const parts = p.split("/").map((x) => {
    let s = x;
    try {
      s = decodeURIComponent(x);
    } catch {
      /* as it is */
    }
    return /^[0-9a-f]{24}$/i.test(s) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(s) || /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s) ? "*" : s;
  });
  for (let i = 1; i < parts.length; i += 1) if (parts[i - 1] === "s" || parts[i - 1] === "site" || parts[i - 1] === "sites") parts[i] = "*";
  const schema = /(?:^|&)schema=(\w+)/.exec(q)?.[1];
  return `${method} ${parts.join("/")}${schema ? `?${schema}` : ""}`;
}

const kindOf = (v) => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v);
// A key that is itself data (an id, address, number or name) is not a field name.
const fieldName = (k) => (/^[A-Za-z_][A-Za-z0-9_-]{0,47}$/.test(k) && !/^[0-9a-f]{8,}$/i.test(k) && !/^([0-9a-f]{2}[-_:]){3}/i.test(k) ? k : "*");

// { path: { k: kinds, n: times seen } } of one answer; "data[].mac" is the MAC of each list item.
export function shapeOf(json, by = null) {
  const out = {};
  const see = (path, v) => {
    const f = (out[path] ||= { k: [], n: 0 });
    f.n += 1;
    const kind = kindOf(v);
    if (!f.k.includes(kind)) f.k.push(kind);
    if (kind === "list") {
      for (const x of v.slice(0, ITEMS)) {
        const kind = by && x && typeof x === "object" && path === "data" ? by(x) : null;
        see(`${path}[${typeof kind === "string" && fieldName(kind) !== "*" ? kind : ""}]`, x);
      }
    } else if (kind === "object") {
      const keys = Object.keys(v);
      const names = new Set();
      for (const k of keys) {
        const name = keys.length > 400 ? "*" : fieldName(k);
        if (name === "*" && names.has("*")) continue; // one of them is enough
        names.add(name);
        see(path ? `${path}.${name}` : name, v[k]);
      }
    }
  };
  see("", json);
  return out;
}

export const parentOf = (path) => (path.endsWith("]") ? path.slice(0, path.lastIndexOf("[")) : path.includes(".") ? path.slice(0, path.lastIndexOf(".")) : "");

function mergeShape(a, b) {
  const out = a || {};
  for (const [p, f] of Object.entries(b)) {
    const g = (out[p] ||= { k: [], n: 0 });
    g.n += f.n;
    for (const k of f.k) if (!g.k.includes(k)) g.k.push(k);
  }
  return out;
}

// Answers seen since the last save. They belong to a version only once the version read after
// them is still the same one; otherwise the update came in between and they are dropped.
export function recorder() {
  let pending = {};
  const last = new Map();
  const at = (key) => (pending[key] ||= { n: 0, failed: 0, fields: {} });
  return {
    answer(method, path, json, now = Date.now()) {
      const key = endpointOf(method, path);
      if (json == null || now - (last.get(key) ?? -Infinity) < AGAIN_MS) return;
      last.set(key, now);
      const e = at(key);
      e.n += 1;
      e.fields = mergeShape(e.fields, shapeOf(json, KIND.find(([re]) => re.test(key))?.[1]));
    },
    failure(method, path, status) {
      if (status === 404 || status === 400 || status === 405) at(endpointOf(method, path)).failed += 1;
    },
    take() {
      const out = pending;
      pending = {};
      last.clear();
      return out;
    },
  };
}

// `versions`: [{ version, at, endpoints }], oldest first. `sure`: the same version was read before
// and after these answers.
export function save(versions, version, seen, sure, now) {
  const list = [...versions];
  let mine = list.find((v) => v.version === version);
  if (!mine) list.push((mine = { version, at: now, endpoints: {} }));
  if (sure) {
    for (const [key, e] of Object.entries(seen)) {
      const have = (mine.endpoints[key] ||= { n: 0, failed: 0, fields: {} });
      have.n += e.n;
      have.failed += e.failed;
      have.fields = mergeShape(have.fields, e.fields);
    }
  }
  // An older version put back: it is the newest again.
  if (list.at(-1) !== mine) list.push(...list.splice(list.indexOf(mine), 1));
  return list.slice(-KEEP);
}

const present = (f) => f.k.filter((k) => k !== "null");
// Fields every parent had in `a` (half of them for one NetLens needs: UniFi leaves some out of a
// few rows), that `b` no longer has or sends as another kind; fields only `b` has.
export function compare(a, b) {
  const gone = [], changed = [], added = [], endpoints = [];
  for (const [key, old] of Object.entries(a.endpoints)) {
    const cur = b.endpoints[key];
    if (!cur) continue;
    if (old.n >= READS && !cur.n && cur.failed >= READS) endpoints.push(key);
    if (cur.n < READS) continue;
    for (const [p, f] of Object.entries(old.fields)) {
      if (!p || p.endsWith("]") || p.endsWith("*")) continue;
      const parent = parentOf(p);
      const now = cur.fields[p];
      if (!now) {
        if (cur.fields[parent]?.k.some((k) => k === "object") && f.n >= (old.fields[parent]?.n ?? Infinity) * (NEEDS[key]?.[p] ? 0.5 : 1)) gone.push({ key, field: p });
      } else if (present(f).length && present(now).length && !present(f).some((k) => now.k.includes(k))) changed.push({ key, field: p, from: present(f).join("/"), to: present(now).join("/") });
    }
    for (const [p, f] of Object.entries(cur.fields)) if (!old.fields[p] && old.fields[parentOf(p)] && f.n >= cur.fields[parentOf(p)].n && !p.endsWith("]") && !p.endsWith("*")) added.push({ key, field: p });
  }
  const missing = [];
  const needed = (list) => list.map((x) => {
    const needs = NEEDS[x.key] || {};
    // The field itself, or something a needed field sits in.
    return needs[x.field] || Object.entries(needs).find(([f]) => f.startsWith(`${x.field}.`) || f.startsWith(`${x.field}[`))?.[1];
  });
  missing.push(...needed([...gone, ...changed]).filter(Boolean));
  for (const key of endpoints) missing.push(...Object.values(NEEDS[key] || {}));
  return { from: a.version, to: b.version, gone, changed, added, endpoints, missing: [...new Set(missing)] };
}

// The newest version against the one before it, once there is enough to say; null before that.
export function latestChange(versions) {
  const [a, b] = versions.slice(-2);
  return b && Object.keys(a.endpoints).length ? { ...compare(a, b), at: b.at } : null;
}

const some = (list) => `${list.slice(0, 12).map((x) => (x.field ? `${x.key} ${x.field}${x.to ? ` (${x.from} to ${x.to})` : ""}` : x)).join(", ")}${list.length > 12 ? ` and ${list.length - 12} more` : ""}`;
export function logLine(c) {
  const parts = [["no longer answered", c.endpoints], ["fields gone", c.gone], ["fields of another kind", c.changed], ["new fields", c.added]].filter(([, l]) => l.length).map(([w, l]) => `${l.length} ${w}: ${some(l)}`);
  return `UniFi Network ${c.from} to ${c.to}, how it answers: ${parts.join("; ") || "nothing changed"}${c.missing.length ? `. NetLens needs: ${c.missing.join(", ")}` : ""}`;
}
export const SETTLED = 3 * HOUR; // after an update, before the line above is written

// Overview's note when something NetLens uses is missing.
export function formatNote(c) {
  if (!c?.missing?.length) return null;
  return {
    id: `format-${c.to}`,
    kind: "data",
    level: "warn",
    ts: c.at,
    title: `UniFi Network ${c.to} no longer sends something NetLens uses`,
    text: `Missing since the update from ${c.from}: ${c.missing.join(", ")}. Those figures may be empty or wrong until NetLens is updated.`,
  };
}
