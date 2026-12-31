// DNS over HTTPS (UU-C-366): NetLens' own lookups, which the gateway must not see as if a device in
// the house had made them. Asked by address, so not even the resolver's name is looked up first.
const RESOLVERS = ["https://1.1.1.1/dns-query", "https://8.8.8.8/resolve"];
const TYPES = { A: 1, PTR: 12 };

export async function ask(server, name, type) {
  const res = await fetch(`${server}?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: "application/dns-json" }, redirect: "error", signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`DNS over HTTPS answered ${res.status}`);
  const body = await res.json();
  // 3: no such name; 2: the zone's own servers don't answer, common for reverse names.
  if (![0, 2, 3].includes(body.Status)) throw new Error(`DNS over HTTPS: status ${body.Status}`);
  return (body.Answer || []).filter((a) => a.type === TYPES[type]).map((a) => String(a.data).replace(/\.$/, ""));
}

// Both resolvers, because a site can answer each with other addresses.
export async function resolveA(host) {
  const got = await Promise.allSettled(RESOLVERS.map((s) => ask(s, host, "A")));
  return { ips: [...new Set(got.flatMap((g) => g.value || []))], errors: got.every((g) => g.reason) ? got.map((g) => g.reason) : [] };
}

// A server's own name, or null.
export async function reverse(ip) {
  const name = `${ip.split(".").reverse().join(".")}.in-addr.arpa`;
  const list = await ask(RESOLVERS[0], name, "PTR").catch(() => ask(RESOLVERS[1], name, "PTR"));
  return list[0]?.toLowerCase() || null;
}
