// Networks whose addresses many unrelated sites share: content delivery networks and big clouds
// (UU-C-366). An address there never says which site was opened. Pure lists, no database.

// Owner in the address table (server/data/ip2asn.tsv.gz) -> the name shown.
const SHARED = {
  "cloudflare.com": "Cloudflare",
  "akamai.com": "Akamai",
  "akamaitechnologies.com": "Akamai",
  "fastly.com": "Fastly",
  "amazon.com": "Amazon cloud",
  "google.com": "Google",
  "microsoft.com": "Microsoft cloud",
  "cdn77.com": "CDN77",
  "datacamp.co.uk": "CDN77",
  "bunny.net": "Bunny CDN",
  "advancedhosting.com": "Advanced Hosting CDN",
  "ovhcloud.com": "OVHcloud",
  "oracle.com": "Oracle Cloud",
  "alibabagroup.com": "Alibaba Cloud",
  "digitalocean.com": "DigitalOcean",
  "linode.com": "Linode",
  "leaseweb.com": "Leaseweb",
  "hetzner.de": "Hetzner",
  "hetzner.com": "Hetzner",
  "gcore.com": "Gcore",
  "edg.io": "Edgio",
  "limelight.com": "Edgio",
  "stackpath.com": "StackPath",
  "imperva.com": "Imperva",
  "incapsula.com": "Imperva",
  "sucuri.net": "Sucuri",
  "keycdn.com": "KeyCDN",
  "cachefly.com": "CacheFly",
  "vercel.com": "Vercel",
  "netlify.com": "Netlify",
};

// A server's own name (reverse DNS), or what the registry calls the block, that says the same more
// exactly than the owner does: a Bunny server stands in a CDN77 network.
const MARKS = [
  [/(^|\.)bunnyinfra\.net$|^bunnycdn/i, "Bunny CDN"],
  [/(^|\.)cloudfront\.net$|^amazo-cf\b/i, "Amazon CloudFront"],
  [/(^|\.)(amazonaws|awsglobalaccelerator)\.com$/i, "Amazon cloud"],
  [/(^|\.)(akamaitechnologies|akamaiedge|akamai)\.(com|net)$/i, "Akamai"],
  [/(^|\.)(1e100\.net|googleusercontent\.com)$/i, "Google"],
  [/(^|\.)fastly\.net$/i, "Fastly"],
  [/(^|\.)cdn77\.(com|net)$/i, "CDN77"],
  [/^cloudflarenet/i, "Cloudflare"],
];

const markOf = (text) => (text ? MARKS.find(([re]) => re.test(String(text).trim()))?.[1] || null : null);

// What to call an address: `owner` from the address table, `ptr` the server's own name, `block` the
// registry's name for it (both only with the lookups on). -> { name, shared, by } or null.
export function describe({ owner = "", ptr = "", block = "", domainOf = (h) => h } = {}) {
  const mark = markOf(ptr) || markOf(block);
  if (mark) return { name: mark, shared: true, by: "network" };
  const net = SHARED[owner] || null;
  // Its own name, unless it is only the owner's, or a number written out by a provider.
  const site = ptr ? domainOf(ptr) : null;
  if (site && site !== owner && !/\d+[-.]\d+[-.]\d+[-.]\d+/.test(ptr) && !/\.arpa$/i.test(ptr)) return { name: site, shared: false, by: "server" };
  if (net) return { name: net, shared: true, by: "network" };
  return owner ? { name: owner, shared: false, by: "owner" } : null;
}

export const isShared = (owner, more = {}) => Boolean(SHARED[owner] || markOf(more.ptr) || markOf(more.block));
