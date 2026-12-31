// Speed tests (UU-C-385): UniFi runs them on the gateway; NetLens reads the results, keeps them, and
// starts one when asked. Network 11 lists results per line; older versions keep only the last one on
// the gateway (health.js). The top part is pure, for tests/speedtest.test.mjs.
import * as db from "./db.js";
import * as unifi from "./unifi.js";
import { logError } from "./log.js";

const KEEP = 400;
export const TIMEOUT_MS = 120e3; // as UniFi's own app
const num = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

export const parse = (list) =>
  (list || []).filter((t) => num(t?.time) > 0 && (num(t.download_mbps) || num(t.upload_mbps)))
    .map((t) => ({ at: num(t.time), down: num(t.download_mbps), up: num(t.upload_mbps), ping: num(t.latency_ms), line: t.wan_networkgroup || null }));

// Newest first, each once: UniFi drops old results, NetLens keeps them.
export function merge(stored, fresh) {
  const by = new Map([...stored, ...fresh].map((t) => [`${t.at}|${t.line}`, t]));
  return [...by.values()].sort((a, b) => b.at - a.at).slice(0, KEEP);
}

// The interface that carries the traffic now; the first line when UniFi doesn't say.
export function wanInterface(gateway) {
  const lines = ["wan1", "wan2", "wan3", "wan4"].map((k) => gateway?.[k]).filter((w) => w?.ifname || w?.uplink_ifname).map((w) => ({ name: w.ifname || w.uplink_ifname, up: w.up }));
  const active = gateway?.uplink?.name;
  return (lines.find((l) => l.name === active) || lines.find((l) => l.up) || lines[0])?.name || null;
}

export function stored() {
  try {
    return JSON.parse(db.getSetting("speedtests", "[]")) || [];
  } catch {
    return [];
  }
}
let readAt = 0;
export async function refresh({ force = false, now = Date.now() } = {}) {
  if (!force && now - readAt < 3600e3) return stored();
  readAt = now;
  let fresh;
  try {
    fresh = parse(await unifi.getSpeedTests());
  } catch (err) {
    if (err.status === 404) return stored(); // an older console: the gateway's last test only
    throw err;
  }
  const old = stored();
  const list = merge(old, fresh);
  if (list.length !== old.length || list[0]?.at !== old[0]?.at) db.setSetting("speedtests", JSON.stringify(list));
  return list;
}

const run = { running: false, startedAt: null, error: null };
export const status = () => ({ ...run, tests: stored() });

export async function start({ now = Date.now(), pollMs = 4000 } = {}) {
  if (run.running) return;
  Object.assign(run, { running: true, startedAt: now, error: null });
  try {
    // What is known before, so that the new one is told apart without comparing clocks.
    const before = new Set((await refresh({ force: true })).map((t) => t.at));
    const gateway = (await unifi.getDevices()).find((d) => /udm|ugw|uxg/.test(d.type || ""));
    if (!gateway) throw new Error("UniFi has no gateway that can run a test");
    const rundate = num(gateway["speedtest-status"]?.rundate);
    await unifi.startSpeedTest(wanInterface(gateway));
    watch(before, rundate, pollMs);
  } catch (err) {
    Object.assign(run, { running: false, error: err.message });
    throw err;
  }
}
async function watch(before, rundate, pollMs) {
  try {
    while (Date.now() - run.startedAt < TIMEOUT_MS) {
      await new Promise((r) => setTimeout(r, pollMs));
      if ((await refresh({ force: true })).some((t) => !before.has(t.at))) return;
      // Consoles without the list: the gateway's own last test.
      const s = (await unifi.getDevices()).find((d) => /udm|ugw|uxg/.test(d.type || ""))?.["speedtest-status"];
      if (num(s?.rundate) > (rundate || 0) && num(s.xput_download) && num(s.xput_upload)) {
        db.setSetting("speedtests", JSON.stringify(merge(stored(), [{ at: num(s.rundate) * 1000, down: num(s.xput_download), up: num(s.xput_upload), ping: num(s.latency), line: null }])));
        return;
      }
    }
    run.error = "UniFi gave no result within 2 minutes";
  } catch (err) {
    run.error = err.message;
    logError("speed test", err);
  } finally {
    run.running = false;
  }
}
