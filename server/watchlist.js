// Watched sites (UU-C-135): name connections UniFi recorded only by IP address.
//
// A browser with secure DNS (DNS over HTTPS) asks Google or Cloudflare directly, so the
// gateway never sees the name and UniFi stores a bare IP. Reverse DNS does not help — an
// address names its host company (reflected.net), not the site. So NetLens looks the
// watched sites up itself, every hour, through the same public resolvers those browsers
// use, and remembers which addresses each one answered with. A bare-IP connection to one of
// those addresses is then named "pornhub.com (matched by address)".
//
// Limits, said on the page too: a site behind a shared network (Cloudflare, Bunny CDN) has the same
// addresses as thousands of others, so a match there names nothing: the row keeps the network's name
// and only its details say which watched sites use the address (UU-C-366). A site that is not on the
// list is never named this way.
//
// The lookups go over HTTPS (UU-C-366). As plain DNS the gateway saw them, and UniFi may name later
// connections of ANY device to such an address after the site NetLens had just asked for.
import * as db from "./db.js";
import { asnOwnerForIp, registrableDomain } from "./classify.js";
import { isShared } from "./networks.js";
import { ADULT, WATCH, watchedDomains } from "./watched.js";
import { resolveA } from "./doh.js";
import * as addresses from "./addresses.js";
import { logError } from "./log.js";
import * as activity from "./activity.js";

export { ADULT };

// Network owners that host nothing but sites of one category: any address of theirs is a
// visit, listed or not. Reflected Networks is Aylo's (Pornhub, YouPorn, RedTube, Brazzers).
const OWNERS = { "reflected.net": { category: ADULT, site: "Aylo sites (Pornhub, YouPorn, RedTube…)" } };

const domainCategory = watchedDomains;
export const watchedCategories = Object.keys(WATCH).flatMap((c) => [c, `${c} (possible)`]);

const sharedIp = (ip) => isShared(asnOwnerForIp(ip), addresses.known(ip) || {});

// A named host on the list ("ei.phncdn.com" -> Adult), else null.
export function categoryForHost(host) {
  return domainCategory.get(registrableDomain(host)) || null;
}

// A row UniFi or NetLens named after a watched site, held against the address it went to:
//   { category }          the name stands
//   { unnamed, maybe }    a shared address with a name NetLens itself had been asking for: it proves
//                         nothing about this device, so the row goes by its address
// `ip`: the address, if known; `borrowed`: NetLens copied the name from another connection;
// `first`: when the row's connections begin.
export function judge({ host, ip, borrowed = false, first = 0 }, { shared = sharedIp, privateSince = Number(db.metaGet("watch_private_since")) || Infinity } = {}) {
  const category = categoryForHost(host);
  if (!category) return null;
  if (!ip || !shared(ip)) return { category };
  const name = String(host).toLowerCase().replace(/^www\./, "");
  // UniFi keeps a name for a while after it saw it.
  const asked = domainCategory.has(name) && first < privateSince + DAY;
  if (borrowed || asked) return { unnamed: true, maybe: [name] };
  return { category: `${category} (possible)` };
}

const DAY = 86400e3;
const HOUR = 3600e3;
const KEEP_MS = 90 * 86400e3; // 60 until UU-C-211: as long as the connection records it names
let running = false;

export async function refresh(now = Date.now(), { force = false } = {}) {
  if (process.env.NETLENS_OFFLINE === "1" || running) return;
  // The first encrypted round comes at once: until then no plain name can be trusted (judge).
  if (!force && db.metaGet("watch_private_since") && now - Number(db.metaGet("watch_refreshed_at") || 0) < HOUR) return;
  running = true;
  try {
    const rows = [];
    let failed = 0;
    let error = null;
    for (const [domain, category] of domainCategory) {
      for (const host of [domain, `www.${domain}`]) {
        const { ips, errors } = await resolveA(host);
        for (const ip of ips) rows.push({ ip, domain, category });
        failed = errors.length ? failed + 1 : 0;
        error = errors[0] || error;
      }
      // Encrypted lookups blocked or no internet: try again next hour, never over plain DNS.
      if (failed >= 4 && !rows.length) {
        logError("watchlist refresh", error);
        activity.progress("names", "watch:failing", "Encrypted DNS lookups of the watched sites fail; trying again every hour. Is DNS over HTTPS blocked on this network?", { state: "done", level: "warn" });
        break;
      }
    }
    if (rows.length) {
      db.saveWatchIps(rows, now);
      if (!db.metaGet("watch_private_since")) {
        db.metaSet("watch_private_since", now);
        activity.note("names", "Watched sites are now looked up over encrypted DNS.");
      }
    }
    db.pruneWatchIps(now - KEEP_MS);
    db.metaSet("watch_refreshed_at", now);
  } catch (err) {
    logError("watchlist refresh", err);
  } finally {
    running = false;
  }
}

// A matcher over what is stored: (ip, t) -> { site, category, match, confidence }, or
// { maybe: [sites] } on a shared network, or null.
// An address counts if a watched site used it within a week of the connection.
export function matcher({ rows = db.watchIps(), shared = sharedIp, ownerOf = asnOwnerForIp } = {}) {
  const byIp = new Map();
  for (const r of rows) {
    if (!byIp.has(r.ip)) byIp.set(r.ip, []);
    byIp.get(r.ip).push(r);
  }
  return (ip, t) => {
    const hits = (byIp.get(ip) || []).filter((r) => r.lastSeen >= t - 7 * DAY);
    if (hits.length) {
      const names = [...new Set(hits.map((h) => h.domain))].sort();
      if (shared(ip)) return { maybe: names };
      return {
        site: names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", "),
        category: hits[0].category,
        match: "address",
        confidence: "likely",
      };
    }
    const o = OWNERS[ownerOf(ip)];
    if (o) return { site: o.site, category: o.category, match: "network", confidence: "likely" };
    return null;
  };
}
