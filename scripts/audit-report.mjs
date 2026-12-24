// Walks every screen the report can produce and fails if its numbers disagree.
//
//   npm run audit                          # against the running app on :3780
//   node scripts/audit-report.mjs http://127.0.0.1:3781
//
// For every cached day (and the 7-day view): the whole network, every device, every app
// on that device, and the services only our classifier names. Each screen must satisfy:
//   header     == Apps table total   == categories total == devices total
//   header     == chart bars + unplacedBytes
//   chart bars == listed sessions + sessionsOmitted          (hourly screens)
// This exists because the owner should not have to find broken screens one screenshot
// at a time: before UU-C-043, 384 of 461 device/app/day selections drew an empty chart
// under a non-empty header, and each was only found when someone looked at it.
import { annotateFlow } from "../server/classify.js";

// A connection record counts from the gateway: bytes_tx reached the device (UU-C-191). A camera,
// which uploads, read as downloading while this was the wrong way round.
const dir = annotateFlow({ source: { mac: "aa" }, destination: {}, flow_start_time: 1, traffic_data: { bytes_total: 100, bytes_rx: 90, bytes_tx: 10 } });
if (dir.bytesTx !== 90 || dir.bytesRx !== 10) throw new Error(`flow direction is swapped: down ${dir.bytesRx}, up ${dir.bytesTx}`);

const base = (process.argv[2] || process.env.UNIFI_URL || "http://127.0.0.1:3780").replace(/\/$/, "");
const TOL = (a, b) => Math.abs(a - b) <= Math.max(64 * 1024, 0.002 * Math.max(a, b));
const sum = (list, f) => (list || []).reduce((n, x) => n + Number(f(x) || 0), 0);
const MB = (x) => `${(x / 1048576).toFixed(1)} MB`;

async function get(path) {
  const res = await fetch(base + path);
  if (!res.ok) throw new Error(`${res.status} ${path}`);
  return res.json();
}

const failures = [];
const stats = { screens: 0, dpi: 0, flows: 0, fullyPlaced: 0, partlyPlaced: 0, unplacedBytes: 0, headerBytes: 0 };

function check(label, r, { appSelected }) {
  stats.screens += 1;
  stats[r.basis] += 1;
  const header = r.totals.bytes;
  const chart = sum(r.timeline, (b) => b.totalBytes);
  const problems = [];
  if (appSelected) {
    const row = r.apps.length === 1 ? r.apps[0].totalBytes : sum(r.apps, (a) => a.totalBytes);
    if (!TOL(row, header)) problems.push(`Apps row ${MB(row)} != header ${MB(header)}`);
  } else if (!TOL(sum(r.apps, (a) => a.totalBytes), header)) {
    problems.push(`Apps table ${MB(sum(r.apps, (a) => a.totalBytes))} != header ${MB(header)}`);
  }
  const cats = sum(r.categories, (c) => c.totalBytes);
  if (r.categories.length && !TOL(cats, header)) problems.push(`categories ${MB(cats)} != header ${MB(header)}`);
  const devs = sum(r.clients, (c) => c.totalBytes);
  if (r.clients.length && !TOL(devs, header)) problems.push(`devices ${MB(devs)} != header ${MB(header)}`);
  if (!TOL(chart + r.unplacedBytes, header)) {
    problems.push(`chart ${MB(chart)} + unplaced ${MB(r.unplacedBytes)} != header ${MB(header)}`);
  }
  if (r.grain === "hour") {
    const listed = sum(r.sessions, (s) => s.bytes) + r.sessionsOmitted.bytes;
    if (!TOL(listed, chart)) problems.push(`sessions ${MB(listed)} != chart ${MB(chart)}`);
  }
  if (r.timeline.some((b) => !(b.coverage > 0) && b.totalBytes > 0)) problems.push("bar drawn in an hour with no detail");
  // Down + up is the total, wherever both are shown (UU-C-191).
  if (!TOL(r.totals.rx + r.totals.tx, header)) problems.push(`down + up ${MB(r.totals.rx + r.totals.tx)} != header ${MB(header)}`);
  const barSplit = sum(r.timeline, (b) => b.down) + sum(r.timeline, (b) => b.up);
  if (!TOL(barSplit, chart)) problems.push(`bars' down + up ${MB(barSplit)} != chart ${MB(chart)}`);
  // A session never names a destination bigger than itself (UU-C-192).
  for (const s of r.sessions) {
    if (s.source === "dpi" && (s.matchedBytes || 0) > 1.25 * s.bytes + 1024) problems.push(`${s.app} ${MB(s.bytes)} lists ${MB(s.matchedBytes)} of destinations`);
    if (!TOL(Number(s.down || 0) + Number(s.up || 0), s.bytes)) problems.push(`${s.app} down + up != ${MB(s.bytes)}`);
  }
  // "Not placed" is only allowed where time detail is actually missing. With full detail,
  // missing bytes mean the buckets lost them — the 5-minute seam loss (UU-F-049) hid
  // here as 14.7 GB of "unplaced" on a day with complete detail.
  if (r.grain === "hour" && r.detailCoverage >= 0.999 && !TOL(r.unplacedBytes, 0) && r.unplacedBytes > 0.005 * header) {
    problems.push(`${MB(r.unplacedBytes)} unplaced although every hour has detail`);
  }
  // Local traffic is flow-derived and must stay outside UniFi's own numbers: listed local
  // services can never exceed the local figure, and a local/detected screen (already flow
  // basis end to end) must not also carry one.
  if (sum(r.localServices, (l) => l.bytes) > r.localBytes + 1024) {
    problems.push(`local services ${MB(sum(r.localServices, (l) => l.bytes))} > localBytes ${MB(r.localBytes)}`);
  }
  if (r.basis === "flows" && r.localBytes) problems.push("flow-basis screen also reports localBytes");
  // Time in use (UU-C-108): sessions merged on the clock — never longer than the period, never
  // longer than the listed sessions back to back, never zero when there are sessions.
  if (r.time) {
    const span = r.end - r.start;
    const listedMs = sum(r.sessions, (s) => s.end - s.start);
    if (r.time.inUseMs > span + 1000) problems.push(`time in use ${r.time.inUseMs} ms > period ${span} ms`);
    if (r.time.sessions === r.sessionCount && r.sessions.length === r.sessionCount && r.time.inUseMs > listedMs + 1000) problems.push("time in use > its sessions back to back");
    if (r.time.sessions > 0 && !(r.time.inUseMs > 0)) problems.push("sessions but no time in use");
  }
  // UniFi daily totals fill only days with lost time, never per app or category (UU-C-057).
  if (r.timeline.some((b) => b.fillBytes > 0 && !(b.lost > 0))) problems.push("daily totals drawn on a day with no lost time");
  if (r.dailyFill?.totalBytes && (r.basis !== "dpi" || appSelected)) problems.push("daily totals on an app or flow screen");
  // Lost time (deleted by UniFi before it was saved) must carry no bytes, and must never be
  // counted as time detail (UU-F-053).
  if (r.timeline.some((b) => b.lost >= 0.999 && b.totalBytes > 0)) problems.push("bytes drawn in time marked lost");
  if (r.grain === "hour" && r.timeline.some((b) => b.lost >= 0.999 && b.coverage > 0)) problems.push("lost time counted as detail");
  if (header > 0) {
    stats.headerBytes += header;
    stats.unplacedBytes += r.unplacedBytes;
    if (r.unplacedBytes <= 0.002 * header) stats.fullyPlaced += 1;
    else stats.partlyPlaced += 1;
  }
  if (problems.length) failures.push(`${label}: ${problems.join("; ")}`);
}

const status = await get("/api/cache");
const dayKeys = (status.keys || []).filter((k) => k.fetchedAt).map((k) => k.key).sort();
const periods = [...dayKeys.map((d) => ({ q: `period=custom&date=${d}`, label: d })), { q: "period=7d", label: "7d" }, { q: "period=30d", label: "30d" }, { q: "period=90d", label: "90d" }];

// A clicked hour (UU-C-075): the two busiest hours of every day get the same walk, and the
// hour's header must equal that hour's bar in the day view.
const hourChecks = [];
for (const { q, label } of periods) {
  const net = await get(`/api/report?${q}`);
  check(`${label} network`, net, { appSelected: false });
  if (net.grain === "hour" && !label.includes(":")) {
    for (const bar of [...net.timeline].filter((b) => b.totalBytes > 0).sort((a, b) => b.totalBytes - a.totalBytes).slice(0, 2)) {
      const hq = `${q}&from=${bar.t}&to=${bar.t + 3600000}`;
      periods.push({ q: hq, label: `${label} ${bar.label}` });
      hourChecks.push({ hq, label: `${label} ${bar.label}`, dayBar: bar.totalBytes });
    }
  }
  for (const app of net.apps.filter((a) => a.totalBytes >= 1048576)) {
    check(`${label} network / ${app.app}`, await get(`/api/report?${q}&appId=${encodeURIComponent(app.appId)}`), { appSelected: true });
  }
  for (const client of net.clients.filter((c) => c.totalBytes >= 1048576)) {
    const qm = `${q}&mac=${encodeURIComponent(client.mac)}`;
    const dev = await get(`/api/report?${qm}`);
    check(`${label} ${client.name}`, dev, { appSelected: false });
    for (const app of dev.apps.filter((a) => a.totalBytes >= 1048576)) {
      check(`${label} ${client.name} / ${app.app}`, await get(`/api/report?${qm}&appId=${encodeURIComponent(app.appId)}`), { appSelected: true });
    }
    for (const svc of (dev.appChoices || []).filter((c) => c.source === "detected" || c.source === "local").slice(0, 6)) {
      check(`${label} ${client.name} / ${svc.app} (detected)`, await get(`/api/report?${qm}&appId=${encodeURIComponent(svc.value)}`), { appSelected: true });
    }
  }
  if (!label.includes(":")) await checkSites(q, label);
  process.stdout.write(`  ${label.padEnd(10)} ${String(stats.screens).padStart(6)} screens checked\n`);
}

// Sites (UU-C-135): every connection counted once, whatever the grouping, filter or device.
async function checkSites(q, label) {
  const one = async (qs, name) => {
    const s = await get(`/api/sites?${qs}`);
    stats.screens += 1;
    const bad = (m) => failures.push(`${label} sites ${name}: ${m}`);
    const listed = { n: sum(s.sites, (r) => r.n), bytes: sum(s.sites, (r) => r.bytes) };
    if (!s.truncated && (listed.n !== s.total.n || listed.bytes !== s.total.bytes)) bad(`rows ${listed.n}/${listed.bytes} != total ${s.total.n}/${s.total.bytes}`);
    if (!/cat=/.test(qs) && sum(s.categories, (c) => c.n) !== s.total.n) bad("category chips do not add up to the total");
    if (!/(cat|q)=/.test(qs) && s.total.n + s.hidden.n !== s.all.n) bad(`shown ${s.total.n} + hidden ${s.hidden.n} != all ${s.all.n}`);
    if (/bg=1/.test(qs) && s.hidden.n) bad("background hidden although asked for");
    return s;
  };
  const all = await one(`${q}&bg=1`, "all");
  const grouped = await one(`${q}&bg=1&group=domain`, "grouped");
  if (grouped.all.n !== all.all.n || grouped.all.bytes !== all.all.bytes) failures.push(`${label} sites: grouping by domain changed the totals`);
  await one(q, "default");
  const cat = all.categories[0];
  if (cat) {
    const c = await one(`${q}&bg=1&cat=${encodeURIComponent(cat.category)}`, cat.category);
    if (c.total.n !== cat.n) failures.push(`${label} sites: ${cat.category} chip says ${cat.n}, filtered list has ${c.total.n}`);
  }
  let perDevice = 0;
  for (const d of all.devices) perDevice += (await one(`${q}&bg=1&mac=${encodeURIComponent(d.mac)}`, d.name)).all.n;
  if (perDevice !== all.all.n) failures.push(`${label} sites: devices add up to ${perDevice}, all devices ${all.all.n}`);
  const top = all.sites[0];
  if (top) {
    const h = await get(`/api/sites/hits?${q}&bg=1&key=${encodeURIComponent(top.key)}`);
    if (!h.hits.length && top.last > 0) failures.push(`${label} sites: no connections behind ${top.site}`);
  }
}

for (const { hq, label, dayBar } of hourChecks) {
  const r = await get(`/api/report?${hq}`);
  if (Math.abs(r.totals.bytes - dayBar) > Math.max(1024, dayBar * 1e-6)) failures.push(`${label}: hour header ${r.totals.bytes} != day-view bar ${dayBar}`);
}

// A device's history (UU-C-198): every period, every switch, access point and gateway.
{
  const map = await get("/api/network");
  for (const n of [map.gateway, ...map.nodes].filter(Boolean)) {
    for (const days of [1, 7, 30, 90]) {
      const h = await get(`/api/network/history?mac=${encodeURIComponent(n.mac)}&days=${days}`);
      const label = `${n.name} history ${days}d`;
      stats.screens += 1;
      if (h.days !== days) failures.push(`${label}: answered for ${h.days} days`);
      for (const r of h.radios) {
        if (r.series.length !== Math.ceil((h.end - h.start) / h.step)) failures.push(`${label}: ${r.band} has ${r.series.length} bars`);
        if (r.series.some((s) => s.util != null && (s.util < 0 || s.util > s.peak || s.peak > 100))) failures.push(`${label}: ${r.band} busy outside 0-100 or above its peak`);
        const now = n.radios.find((x) => x.radio === r.radio);
        if (now && now.channel !== r.channel) failures.push(`${label}: ${r.band} ends on channel ${r.channel}, map says ${now.channel}`);
      }
      if (h.ports.some((p) => p.errors < 0)) failures.push(`${label}: negative errors`);
      if (h.events.some((e, i) => i && e.ts > h.events[i - 1].ts)) failures.push(`${label}: changes not newest first`);
    }
  }

  // The whole network over time (UU-C-213): bars per period, sane values, and every change on a
  // device's own history appears in the network's (when it is within the shown list).
  for (const days of [1, 7, 30, 90]) {
    const t = await get(`/api/network/timeline?days=${days}`);
    const label = `network history ${days}d`;
    stats.screens += 1;
    if (t.series.length !== Math.ceil((t.end - t.start) / t.step)) failures.push(`${label}: ${t.series.length} bars`);
    if (t.series.some((s) => (s.devices != null && (s.devices < 0 || s.wifi < 0 || s.wired < 0 || s.wifi + s.wired !== s.devices)) || (s.down != null && (s.down < 0 || s.down > s.downPeak)))) failures.push(`${label}: devices or speed out of range`);
    if (t.events.some((e, i) => i && e.ts > t.events[i - 1].ts)) failures.push(`${label}: changes not newest first`);
    if (!t.moreEvents) {
      for (const n of [map.gateway, ...map.nodes].filter(Boolean)) {
        const h = await get(`/api/network/history?mac=${encodeURIComponent(n.mac)}&days=${days}`);
        const missing = h.events.filter((e) => !t.events.some((x) => x.ts === e.ts && x.what === e.what));
        if (missing.length) failures.push(`${label}: ${missing.length} change(s) of ${n.name} missing, e.g. "${missing[0].what}"`);
      }
    }
  }

  // The map at a time (UU-C-213): asked for the newest sample's time, it is the live map.
  const atNow = await get(`/api/network?at=${map.ts}`);
  const chips = (m) => [m.gateway, ...m.nodes].filter(Boolean).flatMap((n) => n.clients.map((c) => `${n.mac}|${c.mac}|${c.port ?? ""}`)).concat((m.loose || []).map((c) => `-|${c.mac}`)).sort().join(",");
  stats.screens += 1;
  if (chips(atNow) !== chips(map)) failures.push("network map at now differs from the live map");
  if (atNow.wan?.ip !== map.wan?.ip) failures.push("network map at now shows another public IP");

  // Drops (UU-C-245): never negative, never more than a whole share.
  for (const n of [map.gateway, ...map.nodes].filter(Boolean)) {
    for (const p of n.ports || []) {
      const x = p.drops24h;
      if (x && (x.toDevice < 0 || x.fromDevice < 0 || x.share < 0 || x.share > 1)) failures.push(`network map: ${n.name} port ${p.idx} drops out of range`);
      if ("txDropped" in p || "txPackets" in p) failures.push(`network map: ${n.name} port ${p.idx} sends raw counters`);
    }
  }

  // Wi-Fi and Internet (UU-C-239): sane shares, the nearby list's sifted parts drawn from the
  // whole, every bar in place, outages inside the period.
  for (const days of [1, 7, 30]) {
    const w = await get(`/api/wifi/summary?days=${days}`);
    const label = `wifi ${days}d`;
    stats.screens += 1;
    for (const a of w.aps) for (const r of a.radios) if ([r.util, r.interf, r.avgUtil].some((v) => v != null && (v < 0 || v > 100)) || (r.interf != null && r.util != null && r.interf > r.util + 1)) failures.push(`${label}: ${a.name} ${r.band} busy share out of range`);
    const n = w.nearby;
    const keys = new Set(n.all.map((g) => `${g.name}|${g.band}`));
    if (n.competing.some((g) => !keys.has(`${g.name}|${g.band}`) || g.signal < n.threshold)) failures.push(`${label}: a competing network is not in the list or is too faint`);
    if (n.all.reduce((s, g) => s + g.radios, 0) > n.heard) failures.push(`${label}: more radios grouped than heard`);
    if (n.all.some((g) => !g.name && g.channels.length > 1)) failures.push(`${label}: hidden radios on different channels grouped as one`);
    // Channel advice (UU-C-241): only to a free, non-radar channel at least 10 points quieter.
    for (const a of w.advice || []) {
      if (!a.suggest) continue;
      const to = a.options.find((o) => o.channel === a.suggest.channel);
      if (!to || to.usedBy.length || to.dfs || to.current || to.clean === false || (to.loud != null && a.current?.loud != null && to.loud > a.current.loud + 6) || !(a.current && a.current.util - to.util >= 10)) failures.push(`${label}: ${a.ap} ${a.band} told to move to ${a.suggest.channel} without reason`);
    }
    const i = await get(`/api/internet?days=${days}`);
    stats.screens += 1;
    if (i.series.length !== Math.ceil((i.end - i.start) / i.step)) failures.push(`internet ${days}d: ${i.series.length} bars`);
    if (i.availability != null && (i.availability < 0 || i.availability > 100)) failures.push(`internet ${days}d: availability ${i.availability}`);
    if (i.outages.some((o) => o.from < i.start - 1 || (o.to && o.to < o.from))) failures.push(`internet ${days}d: an outage outside the period`);
    if (i.series.some((s) => s.down != null && s.downPeak != null && s.down > s.downPeak + 0.1)) failures.push(`internet ${days}d: an average above its peak`);
  }
}

// Firewall rules (UU-C-270): in UniFi's order, each a full sentence, the zone table square,
// and each rule's 7-day block count the same as the Protection page's for that rule.
{
  const f = await get(`/api/firewall`);
  stats.screens += 1;
  if (f.at) {
    if (f.rules.some((r, i) => i && r.index < f.rules[i - 1].index)) failures.push("firewall: rules out of UniFi's order");
    if (f.rules.concat(f.builtin).some((r) => !r.from.text || !r.to.text || !["allow", "block", "reject"].includes(r.action))) failures.push("firewall: a rule without a full description");
    if (f.matrix.some((z) => z.cells.length !== f.matrix.length)) failures.push("firewall: the zone table is not square");
    // The rest of the Policy Engine: every item read is described.
    if ([...(f.qos || []), ...(f.objects || []), ...f.other.flatMap((g) => g.items)].some((x) => !x.text || /undefined|null/.test(x.text))) failures.push("firewall: a policy without a description");
    if ((f.filters || []).some((x) => !x.blocks.length && !x.block.length)) failures.push("firewall: a content filter that blocks nothing");
    const t = await get(`/api/threats?period=7d`);
    const seen = new Map();
    for (const x of t.incidents || []) if (x.kind === "rule" && x.rule) seen.set(x.rule, (seen.get(x.rule) || 0) + x.n);
    for (const r of f.rules) if (r.action !== "allow" && (r.blocks?.connections || 0) !== (seen.get(r.name) || 0)) failures.push(`firewall: "${r.name}" shows ${r.blocks?.connections || 0} blocks, Protection ${seen.get(r.name) || 0}`);
  } else failures.push("firewall: no rules in the demo");
}

// Wi-Fi history and unnamed traffic (UU-C-286, UU-C-287): newest first, counts match the list,
// time shares add up; the owners of unnamed traffic add up to its total.
{
  const devs = await get(`/api/devices`);
  const list = (devs.devices || devs.clients || []).filter((d) => !d.wired).slice(0, 8);
  for (const d of list) {
    const h = await get(`/api/devices/${encodeURIComponent(d.mac)}/wifi-history?days=7`);
    stats.screens += 1;
    if (h.events.some((e, i) => i && e.ts > h.events[i - 1].ts)) failures.push(`wifi history ${d.mac}: not newest first`);
    if (!h.more) for (const [k, kind] of [["connects", "connect"], ["disconnects", "disconnect"], ["roams", "roam"], ["bandChanges", "band"]]) if (h.counts[k] !== h.events.filter((e) => e.kind === kind).length) failures.push(`wifi history ${d.mac}: ${k} ${h.counts[k]} does not match the list`);
    const share = h.where.reduce((n, x) => n + x.share, 0);
    if (h.where.length && Math.abs(share - 100) > h.where.length) failures.push(`wifi history ${d.mac}: time shares add to ${share}%`);
    if (h.events.some((e) => (e.kind === "roam" || e.kind === "band") && !e.from)) failures.push(`wifi history ${d.mac}: a roam without where it came from`);
    const r = await get(`/api/report?period=today&mac=${encodeURIComponent(d.mac)}`);
    if (r.unnamedTo && r.unnamedTo.owners.reduce((n, o) => n + o.bytes, 0) !== r.unnamedTo.bytes && r.unnamedTo.owners.length < 6) failures.push(`unnamed ${d.mac}: owners do not add up to the total`);
  }
}

// A wired device's speed is its port's (UU-C-291): the demo TV is 100 Mbps; in standby its port is
// down while UniFi still says 2500 for three updates. Overview must not treat it as a device that
// used to link faster.
{
  const devs = await get(`/api/devices`);
  const tv = (devs.devices || devs.clients || []).find((d) => d.name === "Living room TV");
  if (tv) {
    for (const q of ["days=7", "days=30", `date=${new Date(Date.now() - 86400e3).toLocaleDateString("en-CA")}`]) {
      const f = await get(`/api/findings?${q}`);
      stats.screens += 1;
      const bad = (f.findings || []).filter((x) => x.mac === tv.mac && /^(link|drop)-/.test(x.id));
      if (bad.length) failures.push(`slow link ${q}: the TV is flagged (${bad.map((x) => x.title).join("; ")}) though its port was down when UniFi said 2500`);
    }
  }
}

// Overview's cards (UU-C-323): every note is on exactly one card, in a known group.
for (const q of ["", "?days=7", "?days=30"]) {
  const f = await get(`/api/findings${q}`);
  stats.screens += 1;
  const on = f.cards.flatMap((c) => c.items.map((i) => i.id)).sort().join("|");
  const want = f.findings.map((x) => x.id).sort().join("|");
  if (on !== want) failures.push(`overview cards ${q || "today"}: the cards and the notes differ`);
  if (f.cards.some((c) => !["needs", "know", "history"].includes(c.group) || !c.title || c.items.some((i) => !i.short))) failures.push(`overview cards ${q || "today"}: a card without a group or words`);
}

// The Devices list (UU-C-293): every device has a type, today's data is the same number the
// device page and Apps show (one source), its top apps add up to no more than that, and a VM /
// container that folds under a host names a host that is itself in the list.
{
  const devs = (await get(`/api/devices`)).devices || [];
  const macs = new Set(devs.map((d) => d.mac));
  for (const d of devs) {
    stats.screens += 1;
    if (!d.type?.kind) failures.push(`devices ${d.mac}: no type`);
    if (d.host && !macs.has(d.host.mac)) failures.push(`devices ${d.mac}: folds under ${d.host.mac}, which is not in the list`);
    const r = await get(`/api/report?period=today&mac=${encodeURIComponent(d.mac)}`);
    const want = r.totals?.source === "dpi" ? r.totals.bytes : 0;
    if ((d.today?.bytes || 0) !== want) failures.push(`devices ${d.mac}: today ${d.today?.bytes || 0} B on Devices, ${want} B on its page`);
    if (d.today && d.today.apps.reduce((n, a) => n + a.bytes, 0) > d.today.bytes) failures.push(`devices ${d.mac}: top apps add up to more than its total`);
  }
}

// Wi-Fi problems from the access points' logs (UU-C-299): counts hold together, a reason sits
// only on a disconnect, and a device whose DNS kept timing out today is on Overview.
{
  const devs = ((await get(`/api/devices`)).devices || []).filter((d) => !d.wired);
  const today = new Date().toLocaleDateString("en-CA");
  const findings = (await get(`/api/findings`)).findings || [];
  for (const d of devs) {
    stats.screens += 1;
    const p = await get(`/api/devices/${encodeURIComponent(d.mac)}/wifi-problems?days=7`);
    if (p.dns.timeouts < p.dns.events) failures.push(`wifi problems ${d.mac}: fewer timeouts than timeout events`);
    if (p.anomalies.some((a) => !(a.n > 0) || !a.label)) failures.push(`wifi problems ${d.mac}: an anomaly without a count or words`);
    if (p.leaves.some((l) => typeof l.own !== "boolean" || !l.text)) failures.push(`wifi problems ${d.mac}: a leave without its meaning`);
    const h = await get(`/api/devices/${encodeURIComponent(d.mac)}/wifi-history?days=7`);
    if ((h.events || []).some((e) => e.why && e.kind !== "disconnect")) failures.push(`wifi history ${d.mac}: a leave reason on something that is not a disconnect`);
    const t = await get(`/api/devices/${encodeURIComponent(d.mac)}/wifi-problems?date=${today}`);
    const want = t.dns.events >= 3 && t.dns.timeouts >= 10;
    if (want !== findings.some((f) => f.id === `dns-${d.mac}`)) failures.push(`overview ${d.mac}: DNS timeouts ${t.dns.timeouts} in ${t.dns.events} events today, finding ${want ? "missing" : "shown anyway"}`);
    // Band steering (UU-C-304): answers never exceed requests by more than the merge allows, and
    // Overview flags a device exactly when it refused 5+ times and most of its answers.
    const st = t.steer || { asked: 0, moved: 0, refused: 0, own: 0 };
    if ([st.asked, st.moved, st.refused, st.own].some((x) => !(x >= 0))) failures.push(`wifi problems ${d.mac}: a negative or missing steering count`);
    const wantSteer = st.refused >= 5 && st.refused >= 0.8 * (st.refused + st.moved);
    if (wantSteer !== findings.some((f) => f.id === `steer-${d.mac}`)) failures.push(`overview ${d.mac}: refused ${st.refused}, moved ${st.moved} today, steering finding ${wantSteer ? "missing" : "shown anyway"}`);
  }
}
// Cable links (UU-C-311): every wired device's drops come back with words and a known reading,
// a wake-up always follows a sleep, and Overview flags a port exactly when 6+ drops today that sleep,
// waking or standby don't explain — counted here from the device pages, once per port.
{
  const wired = ((await get(`/api/devices`)).devices || []).filter((d) => d.wired);
  const today = new Date().toLocaleDateString("en-CA");
  const findings = (await get(`/api/findings`)).findings || [];
  const ports = new Map();
  for (const d of wired) {
    stats.screens += 1;
    const c = await get(`/api/devices/${encodeURIComponent(d.mac)}/cable?date=${today}`);
    for (const p of c.ports) {
      for (const x of p.drops) if (!x.text || !["asleep", "woke", "slower", "back", "down"].includes(x.what)) failures.push(`cable ${d.mac}: a drop without a reading or words`);
      for (const [i, x] of p.drops.entries()) if (x.what === "woke" && p.drops[i + 1] && p.drops[i + 1].what !== "asleep") failures.push(`cable ${d.mac}: a wake-up that does not follow a sleep`);
      // Containers share their server's port, so the port's count is the largest any device shows.
      const k = `${p.swMac}-${p.port}`;
      ports.set(k, Math.max(ports.get(k) || 0, p.drops.filter((x) => x.what === "back" || x.what === "down").length));
    }
  }
  for (const [k, n] of ports) if (n >= 6 !== findings.some((f) => f.id === `link-${k}`)) failures.push(`overview: port ${k} had ${n} unexplained drops today, finding ${n >= 6 ? "missing" : "shown anyway"}`);
}

console.log(`\nscreens: ${stats.screens} (DPI basis ${stats.dpi}, flow basis ${stats.flows})`);
console.log(`chart places the whole header: ${stats.fullyPlaced}; part of it unplaced (no 5-minute detail): ${stats.partlyPlaced}`);
console.log(`bytes without time detail: ${MB(stats.unplacedBytes)} of ${MB(stats.headerBytes)} summed over screens`);
if (failures.length) {
  console.log(`\nFAIL ${failures.length} screen(s) disagree:`);
  for (const f of failures.slice(0, 40)) console.log(`  ${f}`);
  if (failures.length > 40) console.log(`  ... ${failures.length - 40} more`);
  process.exit(1);
}
console.log("\nPASS every screen adds up");
