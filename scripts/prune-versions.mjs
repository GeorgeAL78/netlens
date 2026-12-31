// Keeps the newest version and the five before it, everywhere NetLens is published (UU-C-375):
// GitHub releases with their tags, Docker Hub, and ghcr.io. The rest is deleted for good.
//
//   node scripts/prune-versions.mjs            # says what would go
//   node scripts/prune-versions.mjs --delete   # deletes it
//
// GITHUB_TOKEN covers GitHub and ghcr.io, DOCKER_USERNAME and DOCKER_PASSWORD Docker Hub; a
// place without its keys is left alone. Run by .github/workflows/prune.yml after each release.
import path from "node:path";
import { fileURLToPath } from "node:url";

const OWNER = "GeorgeAL78", NAME = "netlens", HUB = "gjergjk/netlens";
export const OLDER = 5;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function newestFirst(names) {
  const parts = (n) => n.match(VERSION).slice(1).map(Number);
  return [...new Set(names.filter((n) => VERSION.test(n)).map((n) => n.replace(/^v/, "")))].sort((a, b) => {
    const x = parts(a), y = parts(b);
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
}

// Only plain versions are ever old: "latest", "beta" and anything unknown stay.
export const isOld = (name, keep) => VERSION.test(name) && !keep.has(name.replace(/^v/, ""));

// An image is several entries: the tagged one points at the others. An untagged entry goes only
// when no staying image needs it and it is over an hour old, as a release may be under way.
export function oldImages(entries, keep, needed, now = Date.now()) {
  return entries.filter((e) => !needed.has(e.name) && (e.tags.length ? e.tags.every((t) => isOld(t, keep)) : now - Date.parse(e.created) > 3600e3));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(url, options = {}) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, options);
    const wait = Number(res.headers.get("retry-after")) || 20;
    if (i < 3 && (res.status === 429 || res.status >= 500 || (res.status === 403 && res.headers.get("retry-after")))) { await sleep(wait * 1000); continue; }
    if (res.status === 404 && options.method === "DELETE") return null;
    if (!res.ok) throw new Error(`${options.method || "GET"} ${new URL(url).pathname}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.status === 204 || options.method === "DELETE" ? null : res.json();
  }
}

async function main() {
  const really = process.argv.includes("--delete");
  const { GITHUB_TOKEN, DOCKER_USERNAME, DOCKER_PASSWORD } = process.env;
  if (!GITHUB_TOKEN) throw new Error("GITHUB_TOKEN is missing");
  const gh = { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" };
  const api = "https://api.github.com";
  const all = async (url) => {
    const out = [];
    for (let page = 1; ; page++) {
      const rows = await call(`${url}?per_page=100&page=${page}`, { headers: gh });
      out.push(...rows);
      if (rows.length < 100) return out;
    }
  };

  const releases = (await all(`${api}/repos/${OWNER}/${NAME}/releases`)).filter((r) => !r.draft);
  const versions = newestFirst(releases.filter((r) => !r.prerelease).map((r) => r.tag_name));
  const keep = new Set(versions.slice(0, OLDER + 1));
  if (keep.size < OLDER + 1) return console.log(`only ${keep.size} versions: nothing to delete`);
  console.log(`staying: ${[...keep].join(", ")}`);

  // Look everywhere before deleting anywhere: every staying version must be there and complete.
  const pkg = `${api}/users/${OWNER}/packages/container/${NAME}/versions`;
  const entries = (await all(pkg)).map((v) => ({ id: v.id, name: v.name, tags: v.metadata.container.tags, created: v.created_at }));
  const { token } = await call(`https://ghcr.io/token?scope=repository:${OWNER.toLowerCase()}/${NAME}:pull&service=ghcr.io`);
  const accept = ["oci.image.index.v1", "docker.distribution.manifest.list.v2", "oci.image.manifest.v1", "docker.distribution.manifest.v2"].map((t) => `application/vnd.${t}+json`).join(",");
  const staying = entries.filter((e) => e.tags.some((t) => !isOld(t, keep)));
  for (const v of [...keep, "latest"]) if (!staying.some((e) => e.tags.includes(v))) throw new Error(`ghcr.io has no ${v}: stopped, nothing deleted`);
  const present = new Set(entries.map((e) => e.name)), needed = new Set();
  const follow = async (digest) => {
    if (needed.has(digest)) return;
    if (!present.has(digest)) throw new Error(`ghcr.io misses a piece of a staying image: stopped, nothing deleted`);
    needed.add(digest);
    const m = await call(`https://ghcr.io/v2/${OWNER.toLowerCase()}/${NAME}/manifests/${digest}`, { headers: { authorization: `Bearer ${token}`, accept } });
    for (const part of m.manifests || []) await follow(part.digest);
  };
  for (const e of staying) await follow(e.name);

  let hubTags = [], hub = null;
  if (DOCKER_USERNAME && DOCKER_PASSWORD) {
    const login = await call("https://hub.docker.com/v2/users/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: DOCKER_USERNAME, password: DOCKER_PASSWORD }) });
    hub = { authorization: `Bearer ${login.token}` };
    for (let url = `https://hub.docker.com/v2/repositories/${HUB}/tags?page_size=100`; url;) {
      const page = await call(url, { headers: hub });
      hubTags.push(...page.results.map((t) => t.name));
      url = page.next;
    }
    for (const v of [...keep, "latest"]) if (!hubTags.includes(v)) throw new Error(`Docker Hub has no ${v}: stopped, nothing deleted`);
  } else console.log("Docker Hub: no keys, left alone");

  const tags = (await all(`${api}/repos/${OWNER}/${NAME}/tags`)).map((t) => t.name);
  const jobs = [
    ...releases.filter((r) => isOld(r.tag_name, keep)).map((r) => ["GitHub release", r.tag_name, `${api}/repos/${OWNER}/${NAME}/releases/${r.id}`, gh]),
    ...tags.filter((t) => isOld(t, keep)).map((t) => ["GitHub tag", t, `${api}/repos/${OWNER}/${NAME}/git/refs/tags/${t}`, gh]),
    ...oldImages(entries, keep, needed).map((e) => [e.tags.length ? "ghcr.io version" : "ghcr.io piece", e.tags.join(",") || e.name.slice(7, 19), `${pkg}/${e.id}`, gh]),
    ...hubTags.filter((t) => isOld(t, keep)).map((t) => ["Docker Hub version", t, `https://hub.docker.com/v2/repositories/${HUB}/tags/${t}/`, hub]),
  ];
  const count = {};
  let failed = 0;
  for (const [what, name, url, headers] of jobs) {
    if (really) {
      try {
        await call(url, { method: "DELETE", headers });
      } catch (e) {
        failed++;
        console.error(`${what} ${name}: ${e.message}`);
        if (failed >= 5) throw new Error("too many failures: stopped");
        continue;
      }
      await sleep(350); // GitHub allows about 180 deletions a minute
    }
    (count[what] ||= []).push(name);
  }
  for (const [what, names] of Object.entries(count)) console.log(`${really ? "deleted" : "would delete"} ${names.length} x ${what}${what.endsWith("piece") ? "" : `: ${names[0]} … ${names.at(-1)}`}`);
  if (!jobs.length) console.log("nothing to delete");
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
