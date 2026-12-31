// Rules that never get their turn (UU-C-395). UniFi takes the first rule that fits a connection, so
// a rule is idle when one above it already takes everything it is about. Only what is certain is
// said: a rule that several others cover together, or lists NetLens can't look into, count as fine.
// Pure, for tests/ruleorder.test.mjs.
import { inSubnet } from "./netsummary.js";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const every = (inner, outer) => inner.length > 0 && inner.every((x) => outer.includes(x));

function hasAddress(outer, inner) {
  if (outer === inner) return true;
  const [base, bits] = outer.split("/"), [ip, own = "32"] = inner.split("/");
  return Boolean(base.includes(".") && ip.includes(".") && bits && Number(own) >= Number(bits) && inSubnet(ip, outer));
}

function spans(port) {
  const out = String(port).split(",").map((p) => p.trim().split("-").map(Number));
  return out.every((p) => p.length <= 2 && p.every((n) => Number.isInteger(n) && n > 0)) ? out.map(([a, b = a]) => [a, b]) : null;
}
function portCovers(a, b) {
  if (!a) return true;
  if (!b) return false;
  const outer = spans(a), inner = spans(b);
  return Boolean(outer && inner) && inner.every(([x, y]) => outer.some(([p, q]) => p <= x && y <= q));
}

// Does one end of rule `a` take in all of that end of rule `b`?
export function endCovers(a, b) {
  if (a.zone !== b.zone) return false;
  if (same(a, b) && a.port !== "a port list") return true;
  // "Everything except": worth no guess.
  if (a.not || !portCovers(a.port, b.port)) return false;
  if (a.target === "ANY") return true;
  if (b.not || a.target !== b.target) return false;
  switch (a.target) {
    case "NETWORK": return every(b.networks, a.networks);
    case "IP": return b.ips.length > 0 && b.ips.every((ip) => a.ips.some((o) => hasAddress(o, ip)));
    case "APP":
    case "APP_CATEGORY": return b.apps.length + b.appCats.length > 0 && b.apps.every((x) => a.apps.includes(x)) && b.appCats.every((x) => a.appCats.includes(x));
    case "WEB": return every(b.domains, a.domains);
    case "REGION": return every(b.regions, a.regions);
    default: return every(b.macs, a.macs);
  }
}

const protocolCovers = (a, b) => a === "all" || a === b || (a === "tcp_udp" && (b === "tcp" || b === "udp"));
const always = (s) => !s || s.mode === "ALWAYS";

export function covers(a, b) {
  return (
    endCovers(a.source, b.source) &&
    endCovers(a.destination, b.destination) &&
    protocolCovers(a.protocol, b.protocol) &&
    (a.ipVersion === "BOTH" || a.ipVersion === b.ipVersion) &&
    (a.stateType === "ALL" || (a.stateType === b.stateType && same(a.states, b.states))) &&
    (always(a.schedule) || same(a.schedule, b.schedule))
  );
}

// Your own idle rules: id → { by, action, same }. `same`: both do the same, so the lower one is only
// superfluous; otherwise the lower one has no effect although it says something else.
export function idle(policies = []) {
  const on = policies.filter((p) => p.enabled).sort((a, b) => a.index - b.index);
  const out = new Map();
  on.forEach((p, i) => {
    if (p.predefined) return;
    const by = on.slice(0, i).find((q) => q.index < p.index && covers(q, p));
    if (by) out.set(p.id, { by: by.name || "an unnamed rule", action: by.action === "ALLOW" ? "allow" : "block", same: (by.action === "ALLOW") === (p.action === "ALLOW") });
  });
  return out;
}
