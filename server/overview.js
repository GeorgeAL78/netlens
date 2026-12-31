// Overview's cards (UU-C-323): the notes of views.findings, one card per device, in three groups.
//   needs   — something the owner can do: name or block, check a cable, fix a password
//   know    — worth knowing, nothing to do right now
//   history — what happened, and known harmless notes; folded on the page
// Pure (no database), so tests/overview.test.mjs can check it.
export const GROUPS = ["needs", "know", "history"];

const familyOf = (f) => String(f.id).split("-")[0];

// One note's group.
export function groupOf(f) {
  const fam = familyOf(f);
  if (fam === "alert" || fam === "new" || fam === "selfcheck" || fam === "format") return "needs";
  // Blocked already: nothing left to do.
  if (f.kind === "security") return f.level === "info" ? "history" : "know";
  // Never got in: somebody's wrong password, or a device whose Wi-Fi password is old.
  if (fam === "join") return f.joins === 0 ? "needs" : "know";
  // A cable, port, channel or piece of equipment to look at.
  if (f.level === "bad") return "needs";
  if (["drop", "link", "channel", "restarts"].includes(fam) || /^dev-(hot|eol)-/.test(f.id)) return f.level === "warn" ? "needs" : "know";
  // The console's own updates (UU-C-388): UniFi OS, and the Network application ("unifi-11.2.51").
  // A Wi-Fi setting someone just changed (UU-C-391).
  if (f.level === "warn" || fam === "bounce" || fam === "os" || fam === "unifi" || fam === "radio") return "know";
  return fam === "drops" || fam === "headroom" || /^dev-fw-/.test(f.id) ? "know" : "history";
}

// Notes about a device that add to its card when it has one, though alone they are history.
const JOINS_CARD = new Set(["steer", "burst"]);

// "iPhone's DNS lookups timed out 14 times in these 7 days" on the iPhone's own card:
// "DNS lookups timed out 14 times".
export function shortTitle(title, name, when) {
  let t = String(title || "");
  if (when && t.endsWith(` ${when}`)) t = t.slice(0, -when.length - 1);
  if (name) {
    for (const lead of [`${name}'s `, `${name} `]) {
      if (t.startsWith(lead)) {
        t = t.slice(lead.length);
        return t.charAt(0).toUpperCase() + t.slice(1);
      }
    }
  }
  return t; // still starts with a name, which keeps its own spelling (qBittorrent, iPhone)
}

// Several devices with only this in common share one card.
const SHARED = {
  new: (n) => `${n} new devices`,
  join: (n) => `${n} devices have trouble joining Wi-Fi`,
  wifi: (n) => `${n} devices on weak Wi-Fi`,
  bounce: (n) => `${n} devices bounce between access points`,
  dns: (n) => `DNS lookups timed out on ${n} devices`,
  unusual: (n) => `${n} devices used far more than usual`,
};

// `nameOf(mac)`; `when`: the words the notes end with ("today", "in these 7 days").
export function cards(findings, { nameOf = () => null, when = "" } = {}) {
  const worst = (a, b) => (GROUPS.indexOf(a) <= GROUPS.indexOf(b) ? a : b);
  const notes = findings.map((f) => {
    const mac = f.mac || (f.kind === "equipment" ? f.device : null) || f.alert?.mac || null;
    return { f, mac, fam: familyOf(f), group: groupOf(f) };
  });
  const byMac = new Map();
  for (const n of notes) if (n.mac && n.group !== "history") byMac.set(n.mac, [...(byMac.get(n.mac) || []), n]);
  // Its history notes join a device's card only when it has one.
  for (const n of notes) if (n.group === "history" && n.mac && JOINS_CARD.has(n.fam) && byMac.has(n.mac)) byMac.get(n.mac).push({ ...n, joined: true });
  const joined = new Set([...byMac.values()].flat().filter((n) => n.joined).map((n) => n.f.id));

  const out = [];
  // Its own group too: with a topic picked, a card is only as serious as the notes left on it.
  const item = (n, name) => ({ id: n.f.id, group: n.group, short: shortTitle(n.f.title, name, when) });
  const shared = new Map();
  for (const [mac, list] of byMac) {
    const only = list.length === 1 && SHARED[list[0].fam] ? `${list[0].fam}|${list[0].group}` : null;
    if (only) shared.set(only, [...(shared.get(only) || []), { mac, n: list[0] }]);
    const name = nameOf(mac) || mac;
    out.push({
      id: `device-${mac}`,
      group: list.map((n) => n.group).reduce(worst),
      title: name,
      mac: list.some((n) => n.f.mac) ? mac : undefined,
      device: list.every((n) => !n.f.mac && n.f.device) ? mac : undefined,
      only,
      items: list.map((n) => item(n, name)),
    });
  }
  const merged = [];
  for (const [key, list] of shared) {
    if (list.length < 2) continue;
    const fam = list[0].n.fam;
    merged.push({
      id: `shared-${fam}`,
      group: list[0].n.group,
      title: SHARED[fam](list.length),
      // Each line has to say which device it is, so the title stays whole.
      items: list.map(({ mac, n }) => (fam === "new" ? { id: n.f.id, group: n.group, short: nameOf(mac) || mac } : item(n, null))),
      key,
    });
  }
  const took = new Set(merged.map((c) => c.key));
  const all = [...merged.map(({ key, ...c }) => c), ...out.filter((c) => !took.has(c.only)).map(({ only, ...c }) => c)];
  for (const n of notes) {
    if (n.mac && n.group !== "history") continue;
    if (joined.has(n.f.id)) continue;
    all.push({ id: n.f.id, group: n.group, title: shortTitle(n.f.title, null, null), single: true, items: [item(n, null)] });
  }
  // Within a group: the worst first, then the newest.
  const rank = { bad: 0, warn: 1, info: 2 };
  const byId = new Map(findings.map((f) => [f.id, f]));
  const level = (c) => Math.min(...c.items.map((i) => rank[byId.get(i.id).level] ?? 2));
  const ts = (c) => Math.max(...c.items.map((i) => byId.get(i.id).ts || 0));
  return all.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || level(a) - level(b) || ts(b) - ts(a));
}
