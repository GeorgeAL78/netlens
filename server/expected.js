// Outside addresses the owner expects (UU-C-394): UniFi's lists call a shared Google or CDN address
// dangerous now and then. A marked one no longer counts in Overview, messages, the weekly report or
// Blocked's figures. UniFi goes on blocking it, and nothing is deleted: Blocked can still show it.
import net from "node:net";
import * as db from "./db.js";

const PRIVATE = /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.|^(::1?$|f[cd]|fe[89ab])/i;
export const isOutside = (ip) => net.isIP(String(ip || "")) > 0 && !PRIVATE.test(ip);
const MOST = 200;

export function list() {
  try {
    const v = JSON.parse(db.getSetting("expected_addresses", "[]"));
    return Array.isArray(v) ? v.filter((x) => isOutside(x?.ip)) : [];
  } catch {
    return [];
  }
}
export const marked = () => new Set(list().map((x) => x.ip));

export function mark(ip, reason, now = Date.now()) {
  const v = String(ip || "").trim().toLowerCase();
  if (!isOutside(v)) throw new Error("Only an address outside your network can be marked");
  const rest = list().filter((x) => x.ip !== v);
  if (rest.length >= MOST) throw new Error(`At most ${MOST} addresses. Remove one first.`);
  db.setSetting("expected_addresses", JSON.stringify([{ ip: v, reason: String(reason || "").trim().slice(0, 200), at: now }, ...rest]));
}
export function unmark(ip) {
  db.setSetting("expected_addresses", JSON.stringify(list().filter((x) => x.ip !== String(ip || "").trim().toLowerCase())));
}

// The outside end of a System Log block (insights.threats).
export const outsideOf = (it) => [it.detail?.destination?.ip, it.detail?.source?.ip, it.target, it.source].filter(isOutside);
