// The weekly report (UU-C-381) as a short message, from facts worked out in index.js. Pure, for
// tests/notify.test.mjs.
export const size = (n) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB` : `${Math.round(n / 1e6)} MB`);
const span = (m) => (m < 120 ? `${m} minutes` : `${Math.round(m / 60)} hours`);
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function weekly(f) {
  const lines = [];
  // One thing first: what to do, if anything.
  lines.push(f.fix ? `Worth a look: ${f.fix}` : "Nothing needs you.");
  if (f.outages?.length) lines.push(`Internet: down ${s(f.outages.length, "time")}, ${span(f.outages.reduce((n, o) => n + o.minutes, 0))} in all.`);
  else if (f.watched) lines.push("Internet: up all week.");
  if (f.bytes) {
    const d = f.before ? (f.bytes - f.before) / f.before : null;
    lines.push(`Data: ${size(f.bytes)}${d == null ? "" : Math.abs(d) < 0.1 ? ", about the same as the week before" : `, ${Math.round(Math.abs(d) * 100)}% ${d > 0 ? "more" : "less"} than the week before`}.`);
  }
  if (f.top?.length) lines.push(`Most data: ${f.top.map((t) => `${t.name} ${size(t.bytes)}`).join(", ")}.`);
  if (f.fresh?.length) lines.push(`${s(f.fresh.length, "new device")}: ${f.fresh.slice(0, 4).join(", ")}${f.fresh.length > 4 ? "…" : "."}`);
  else if (f.fresh) lines.push("No new devices.");
  if (f.weak?.length) lines.push(`Weak Wi-Fi: ${f.weak.slice(0, 4).join(", ")}${f.weak.length > 4 ? "…" : "."}`);
  if (f.blocked) lines.push(`Blocked: ${s(f.blocked, "incident")}.`);
  if (f.limits) lines.push(`Limits passed: ${s(f.limits, "time")}.`);
  if (f.check) lines.push(`Check-up: ${s(f.check, "point")} to look at.`);
  return { title: `Your network, ${f.from} to ${f.to}`, text: lines.join("\n") };
}
