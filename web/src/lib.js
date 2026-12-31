import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

// Shared plumbing for the redesigned interface (UU-C-087): API calls, formatting and a small
// hash router — the URL says which page, day, device and filters are open, so Back, reload
// and bookmarks all work.

// " · ↓ 6.9 GB ↑ 2.1 GB" for a tooltip (UU-C-191); nothing where there is no split.
export const splitTip = (down, up) => (Number(down) || Number(up) ? ` · ↓ ${bytes(down || 0)} ↑ ${bytes(up || 0)}` : "");

// What a session talked to (UU-C-192). UniFi does not link an app to its connections: "likely" is
// a match by size and time, and a session nothing matched says so rather than guess.
export function sessionDetail(s) {
  const names = s.sites?.length ? s.sites.map((x) => (x.addresses > 1 ? `${x.name} (${x.addresses} addresses)` : x.name)).join(", ") : (s.domains || []).join(", ");
  // A small session with no match is nothing to explain; a big one is (a VPN, usually).
  if (s.domainsBasis === "none") return s.bytes >= 50e6 ? "no clear match in the connection records" : "";
  return s.domainsBasis === "size" && names ? `likely ${names}` : names;
}

export async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
  });
  if (res.status === 401) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.hash)}`;
    throw new Error("Login required");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

// How many pages are loading a new view while still showing the old one (UU-C-202): a new
// period, day or filter. The shell shows a bar and dims the page, so old numbers never pass for
// new ones. Background refreshes of the same view do not count — they would flash every 5 minutes.
let pending = 0;
const watchers = new Set();
const setPending = (d) => {
  pending = Math.max(0, pending + d);
  watchers.forEach((w) => w());
};
export const usePending = () =>
  useSyncExternalStore(
    (w) => (watchers.add(w), () => watchers.delete(w)),
    () => pending > 0,
  );

// Load JSON for `path`; reloads when `path` changes, and every `refreshMs` when given.
// `stale` is true while the data shown belongs to an earlier `path`.
export function useApi(path, refreshMs = 0) {
  const [state, setState] = useState({ data: null, error: null, loading: true, of: null });
  const [tick, setTick] = useState(0);
  const shown = useRef({ data: null, of: null });
  shown.current = state;
  useEffect(() => {
    if (!path) return undefined;
    let live = true;
    let counted = shown.current.data != null && shown.current.of !== path;
    if (counted) setPending(1);
    setState((s) => ({ ...s, loading: true, error: null }));
    const done = () => {
      if (counted) setPending(-1);
      counted = false;
    };
    api(path)
      .then((data) => live && setState({ data, error: null, loading: false, of: path }))
      .catch((err) => live && setState((s) => ({ ...s, error: err.message, loading: false })))
      .finally(done);
    return () => {
      live = false;
      done();
    };
  }, [path, tick]);
  useEffect(() => {
    if (!refreshMs) return undefined;
    const id = setInterval(() => setTick((t) => t + 1), refreshMs);
    return () => clearInterval(id);
  }, [refreshMs]);
  const { of, ...rest } = state;
  return { ...rest, stale: rest.loading && rest.data != null && of !== path, reload: useCallback(() => setTick((t) => t + 1), []) };
}

// ---- router ---------------------------------------------------------------------------
function parse() {
  const raw = window.location.hash.replace(/^#/, "") || "/";
  const [p, q = ""] = raw.split("?");
  const parts = p.split("/").filter(Boolean).map(decodeURIComponent);
  return { page: parts[0] || "home", arg: parts[1] || null, query: Object.fromEntries(new URLSearchParams(q)) };
}

// How deep into this tab's NetLens history we are (UU-C-313), kept on each history entry so the
// phone's Back button knows whether going back stays in NetLens or would leave it. A new entry has
// no depth yet and gets the last one plus one; one we came back or forward to keeps its own.
let depth = 0;
function stampDepth() {
  try {
    const d = window.history.state?.nlDepth;
    if (typeof d === "number") depth = d;
    else {
      depth = stampDepth.ready && !replacing ? depth + 1 : depth;
      window.history.replaceState({ ...(window.history.state || {}), nlDepth: depth }, "");
    }
  } catch {
    /* history unavailable: Back goes up a level instead */
  }
  stampDepth.ready = true;
  replacing = false;
}
let replacing = false;
export const canGoBack = () => depth > 0;
// Back within NetLens; opened straight on a page (a bookmark, a link), up one level instead, in
// place of this entry, so Back from there goes further up rather than down again.
export function goBack(route) {
  if (canGoBack()) window.history.back();
  else {
    replacing = true;
    window.location.replace(href(route.page === "device" ? "devices" : "home"));
  }
}

export function useRoute() {
  const [route, setRoute] = useState(() => (stampDepth(), parse()));
  useEffect(() => {
    const on = () => {
      stampDepth();
      setRoute(parse());
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function href(page, arg, query) {
  const q = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== "")).toString() : "";
  return `#/${page === "home" ? "" : page}${arg ? `/${encodeURIComponent(arg)}` : ""}${q ? `?${q}` : ""}`;
}

export function go(page, arg, query) {
  window.location.hash = href(page, arg, query);
}

// ---- formatting -------------------------------------------------------------------------
export function bytes(n) {
  if (n == null || Number.isNaN(n)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = Number(n);
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i += 1;
  }
  // GB and TB keep a decimal (UU-C-178): "237 GB" over a "236 GB" session looked like a
  // missing gigabyte when they were 236.5 and 236.3.
  return `${i === 0 || (v >= 100 && i < 3) ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

export function rate(kbps) {
  if (kbps == null) return "—";
  return kbps >= 1e6 ? `${(kbps / 1e6).toFixed(2)} Gbps` : kbps >= 1000 ? `${Math.round(kbps / 1000)} Mbps` : `${kbps} kbps`;
}

// The WAN right now (UU-C-172): "↓ 120 Mbps · ↑ 8 Mbps · 12% of 1 Gbps". Rates in bytes/s; the
// busier direction against the link speed (full duplex).
export function wanNow(w, linkMbps) {
  if (!w || (w.rxRate == null && w.txRate == null)) return null;
  const kbps = (b) => Math.round(((b || 0) * 8) / 1000);
  const busiest = Math.max(w.rxRate || 0, w.txRate || 0);
  const share = linkMbps ? Math.round(((busiest * 8) / 1e6 / linkMbps) * 100) : null;
  return `↓ ${rate(kbps(w.rxRate))} · ↑ ${rate(kbps(w.txRate))}${share != null ? ` · ${share}% of ${speed(linkMbps)}` : ""}`;
}

export function speed(mbps) {
  if (mbps == null) return "—";
  return mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)} Gbps` : `${mbps >= 10 ? Math.round(mbps) : +Number(mbps).toFixed(1)} Mbps`;
}

export function duration(seconds) {
  if (seconds == null) return "—";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
// UniFi's IPS categories are short codes; the opaque ones spelled out (UU-C-183).
export const IPS_CATEGORY = { ciarmy: "CINS Army reputation list", dshield: "DShield block list", tor: "Tor exit node", compromised: "known compromised host" };
// What stopped a blocked connection, in words.
export const whyBlocked = ({ intrusion, category, rule }) =>
  intrusion ? `intrusion protection: ${IPS_CATEGORY[String(category || "").toLowerCase()] || rule || "no signature recorded"}` : rule ? `your rule “${rule}”` : "a firewall rule";
export const dayLabel = (key) =>
  new Date(`${key}T12:00:00`).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
export const shortDate = (ms) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function addDays(key, n) {
  const d = new Date(`${key}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

export function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function ago(ms) {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

// Heat colour for a share 0..1 of the busiest cell.
export function heat(share) {
  if (!(share > 0)) return "var(--cell-0)";
  if (share < 0.08) return "var(--cell-1)";
  if (share < 0.25) return "var(--cell-2)";
  if (share < 0.5) return "var(--cell-3)";
  if (share < 0.8) return "var(--cell-4)";
  return "var(--cell-5)";
}

// Plumbing rather than something a person uses (UU-C-112): protocols, CDNs, unclassified
// traffic. Filters keep it, but under "Protocols and background". Calls stays an app.
const PLUMBING_CATS = /^(Network protocols|Unknown)$/;
const PLUMBING_NAMES = /^(HTTPS?|SSL\/TLS|DTLS|QUIC|DNS|Unidentified)$|\b(CDN|Akamai|CloudFront|Cloudflare|Fastly|Static Content|User Content|APIs?)\b/i;
export const isPlumbing = (c) =>
  !/^Calls\b/.test(c.app || "") && Boolean(c.infrastructure || PLUMBING_CATS.test(c.category || "") || PLUMBING_NAMES.test(c.app || ""));

// Device groups for pickers (UU-C-116). Phones and watches use a made-up "private" MAC per
// network and change it now and then; every old one stays in UniFi's client list without a
// name. Named devices first (online ones on top), unnamed ones online now next, and old
// unnamed addresses only when you type.
const MAC_RE = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
export const isUnnamed = (c) => {
  const n = String(c.name || c.hostname || "").trim();
  return !n || MAC_RE.test(n) || n.toLowerCase() === String(c.mac).toLowerCase();
};
export function deviceGroups(clients, pick) {
  const item = (c) => ({
    key: `d${c.mac}`,
    label: c.name || c.hostname || c.mac,
    sub: c.online ? "online" : "",
    searchable: [c.hostname, c.mac, c.ip],
    pick: () => pick(c),
  });
  const byName = (a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)) || String(a.name || a.hostname || a.mac).localeCompare(String(b.name || b.hostname || b.mac));
  const list = [...(clients || [])].sort(byName);
  const unnamed = list.filter(isUnnamed);
  return [
    { label: "Devices", items: list.filter((c) => !isUnnamed(c)).map(item) },
    { label: "Unnamed, online now", items: unnamed.filter((c) => c.online).map(item) },
    { label: "Unnamed and offline", searchOnly: true, items: unnamed.filter((c) => !c.online).map((c) => ({ ...item(c), sub: "old private address?" })) },
  ];
}

// What kind of device (UU-C-293): the server's fingerprint.KINDS, in the order a picker lists them.
export const DEVICE_KINDS = [
  ["phone", "Phone"], ["tablet", "Tablet"], ["laptop", "Laptop"], ["computer", "Computer"], ["tv", "TV or streamer"], ["console", "Game console"],
  ["speaker", "Speaker"], ["camera", "Camera or doorbell"], ["watch", "Watch"], ["printer", "Printer"], ["smart", "Smart home"], ["light", "Light"],
  ["car", "Car or charger"], ["server", "Server or NAS"], ["vm", "VM or container"], ["network", "Network gear"], ["other", "Other"],
];
export const kindLabel = (k) => DEVICE_KINDS.find(([id]) => id === k)?.[1] || "Other";
// How NetLens knows the type, for a tooltip.
// UniFi's traffic-based guesses from the gateway's log (UU-C-311), when it has any: "GE Cync A19
// Light Bulb 59 %, GE Cync Indoor Smart Plug 24 %".
export const guessText = (t) => (t?.guesses?.list?.length ? `UniFi's traffic guesses${t.guesses.below ? " (none sure enough to use)" : ""}: ${t.guesses.list.slice(0, 3).map((g) => `${g.name} ${g.pct} %`).join(", ")}` : "");
export const kindSource = (t) =>
  !t ? "" : t.source === "you" ? "set by you" : t.source === "unifi" ? `UniFi's fingerprint${t.model ? `: ${t.model}` : t.family || t.type ? `: ${t.family || t.type}` : ""}${t.unsureModel ? ` (it guesses ${t.unsureModel}, only ${t.confidence} % sure)` : ""}` : t.source === "virtual" ? "its address looks virtual" : t.source === "host" ? "VMs or containers run on it" : t.source === "guess" ? "a guess from its name" : "UniFi did not recognise it";

// ---- pinned devices (UU-C-289) -------------------------------------------------------------
// The owner's shortlist, kept on the server so every browser shows the same. One store, so the
// pin button on a device page and the sidebar agree without a reload.
let pinState = { pins: null };
const pinWatchers = new Set();
const setPins = (pins) => {
  pinState = { pins };
  pinWatchers.forEach((w) => w());
};
let pinsLoading = null;
export function loadPins() {
  if (!pinsLoading) pinsLoading = api("/api/pins").then((d) => setPins(d.pins || [])).catch(() => setPins([])).finally(() => (pinsLoading = null));
  return pinsLoading;
}
export function usePins() {
  const s = useSyncExternalStore(
    (w) => (pinWatchers.add(w), () => pinWatchers.delete(w)),
    () => pinState
  );
  useEffect(() => {
    if (s.pins == null) loadPins();
  }, [s.pins]);
  return s.pins;
}
export async function setPinned(mac, pinned, name) {
  const m = String(mac).toLowerCase();
  const before = pinState.pins || [];
  setPins(pinned ? [...before.filter((p) => p.mac !== m), { mac: m, name: name || m }] : before.filter((p) => p.mac !== m));
  try {
    await api(`/api/pins/${encodeURIComponent(m)}`, { method: "POST", body: JSON.stringify({ pinned }) });
  } catch (e) {
    setPins(before);
    throw e;
  }
}

// ---- theme (UU-C-289) ----------------------------------------------------------------------
// "system" follows the device; the choice is per browser. index.html applies it before the
// first paint, so a light-theme reload does not flash dark.
const THEME_KEY = "netlens.theme";
export function themeChoice() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}
export function applyTheme(choice = themeChoice()) {
  const dark = choice === "dark" || (choice === "system" && !window.matchMedia?.("(prefers-color-scheme: light)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
export function setTheme(choice) {
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    /* this visit only */
  }
  applyTheme(choice);
}
