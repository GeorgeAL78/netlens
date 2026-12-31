// The gateway restarting and updating (UU-C-388). It carries the internet line and runs UniFi
// Network, so while it restarts there is no internet and nothing for NetLens to read.
// Pure (no database), so tests/gateway.test.mjs can check it.

// Between two readings of one device: when it started again, from its own uptime; null if it
// did not. The first reading after a restart can come long after it.
export function restartBetween(a, b) {
  if (a?.uptime == null || b?.uptime == null || b.uptime >= a.uptime) return null;
  return Math.max(a.ts, b.ts - b.uptime * 1000);
}

// Overview's note for a UniFi OS update, found between readings `a` and `b`.
export function osUpdateNote(a, b, clock) {
  const to = b.version || b.fw;
  const at = restartBetween(a, b);
  const blind = `NetLens has no reading between ${clock(a.ts)} and ${clock(b.ts)}`;
  return {
    id: `os-${to}-${b.ts}`,
    kind: "equipment",
    level: "info",
    ts: at ?? b.ts,
    title: `UniFi OS updated to ${to}`,
    text: `From ${a.version || a.fw}. ${at != null ? `The gateway restarted at ${clock(at)}. The internet is down while it restarts, usually for a few minutes; ${blind}, so it can't say exactly how long.` : `${blind}.`}`,
    device: b.mac,
  };
}

// Overview's internet check. `down`: outages of 10 minutes or more; `restarts`: when the gateway
// restarted. A restart is no fault, but "up the whole time" would be wrong.
export function internetCheck({ down, restarts, clock, oneDay }) {
  const times = (n) => `${n} time${n === 1 ? "" : "s"}`;
  let text = "Internet up the whole time";
  if (down.length) text = `Internet down ${times(down.length)}`;
  else if (restarts.length === 1 && oneDay) text = `Gateway restarted at ${clock(restarts[0])}`;
  else if (restarts.length) text = `Gateway restarted ${times(restarts.length)}`;
  return { id: "internet", ok: !down.length && !restarts.length, text, page: "internet" };
}
