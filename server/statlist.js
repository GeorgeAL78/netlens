// Every statistic UniFi Network 11 offers, by its own list (UU-C-395): what NetLens uses, what is
// there unused, and what a UniFi update added or took away. Read once a day and after an update.
import * as db from "./db.js";
import * as unifi from "./unifi.js";
import * as activity from "./activity.js";

const DAY = 24 * 3600e3;
// The ones NetLens reads (getStatsSeries), and what for.
export const USED = { wanTrafficBySiteByClient: "daily totals per device", wanBySite: "the internet line's history", wirelessBySiteByDevice: "how busy each Wi-Fi channel is" };

// Names only: a list → [{ name, values }], nested ones as "byApplication.rxBytes".
export function flatten(schemas) {
  const inside = (s, at) => [...(s.values || []).map((v) => at + v), ...(s.nested || []).flatMap((n) => inside(n, `${at}${n.name}.`))];
  return (Array.isArray(schemas) ? schemas : []).filter((s) => s?.name).map((s) => ({ name: String(s.name), values: inside(s, "") }));
}

export function compare(before, after) {
  const all = (l) => new Set(l.flatMap((s) => [s.name, ...s.values.map((v) => `${s.name}.${v}`)]));
  const a = all(before), b = all(after);
  // A whole new statistic is one entry, not one per field.
  const only = (x, y) => [...x].filter((k) => !y.has(k) && !(k.includes(".") && !y.has(k.split(".")[0])));
  return { added: only(b, a), gone: only(a, b) };
}

export function stored() {
  try {
    return JSON.parse(db.getSetting("unifi_stats", "null"));
  } catch {
    return null;
  }
}
const some = (l) => `${l.slice(0, 10).join(", ")}${l.length > 10 ? ` and ${l.length - 10} more` : ""}`;

export async function refresh(version, now = Date.now()) {
  const old = stored();
  if (old && old.version === version && now - old.at < DAY) return old;
  let list;
  try {
    list = flatten(await unifi.getStatSchemas());
  } catch (err) {
    if (err.status !== 404 && err.status !== 400) throw err;
    list = []; // Network 10 has no such list
  }
  let change = old?.change || null;
  if (old?.list?.length && list.length) {
    const c = compare(old.list, list);
    if (c.added.length || c.gone.length) {
      change = { from: old.version, to: version, at: now, ...c };
      const lost = c.gone.filter((k) => USED[k]);
      activity.note("unifi", `UniFi Network ${version} offers other statistics than before.${c.added.length ? ` New: ${some(c.added)}.` : ""}${c.gone.length ? ` Gone: ${some(c.gone)}.` : ""}`, { level: lost.length ? "warn" : "info", now });
    }
  }
  const keep = { at: now, version, list, change };
  db.setSetting("unifi_stats", JSON.stringify(keep));
  return keep;
}
export function shown() {
  const s = stored();
  return s && { ...s, list: s.list.map((x) => ({ ...x, used: USED[x.name] || null })) };
}
