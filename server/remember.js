// Remembered answers and pages kept ready, moved out of index.js (UU-C-325).
import * as viewpool from "./viewpool.js";
import { VIEW_WORKER } from "./role.js";
import { logError } from "./log.js";

// Answers remembered until the data changes (UU-C-166). The data only moves when NetLens reads
// UniFi (a snapshot, Refresh) or something is changed through the API, but every visit used to
// rebuild the page from scratch — and Node answers one request at a time, so a 5-second
// 7-day report also held up every other page. GET answers of the read-only views are kept per
// URL; any snapshot, background refresh or non-GET request starts a new version.
const MEMO_PATHS = new Set(["/api/report", "/api/sites", "/api/findings", "/api/day", "/api/day/hour", "/api/threats", "/api/wifi", "/api/network", "/api/network/history", "/api/network/timeline", "/api/wifi-joins", "/api/wifi/summary", "/api/internet", "/api/firewall", "/api/networks", "/api/checkup"]);

// `todayKey()`: today's day key. `buildOverview(date)`: today's Overview, for a server without view
// workers.
export function createRemember({ todayKey, buildOverview }) {
  const memo = new Map();
  let memoVersion = 0;
  let prewarmTimer = null;
  function dataChanged() {
    memoVersion += 1;
    memo.clear();
    // Several background refreshes finish within seconds of a snapshot: build once, after them.
    clearTimeout(prewarmTimer);
    prewarmTimer = setTimeout(prewarmOverview, 3000);
    prewarmTimer.unref?.();
  }
  // Slow pages someone looked at in the last day are rebuilt after each update too (UU-C-325), on a
  // view worker and one at a time, the most recent first, so a 7-day Overview is ready when it is
  // opened again.
  const SLOW_MS = 1000;
  const KEEP_READY = 4;
  const slowPages = new Map(); // url -> when it was last asked for
  function noteSlow(key, ms) {
    if (ms >= SLOW_MS || slowPages.has(key)) slowPages.set(key, Date.now());
  }
  async function prewarmSlow() {
    const v = memoVersion;
    const since = Date.now() - 24 * 3600e3;
    for (const [key, at] of slowPages) if (at < since) slowPages.delete(key);
    const keys = [...slowPages].sort((a, b) => b[1] - a[1]).slice(0, KEEP_READY).map(([key]) => key);
    for (const key of keys) {
      if (v !== memoVersion || !viewpool.available()) return;
      if (memo.get(key)?.v === v) continue;
      const r = await viewpool.request(key, v).catch(() => null);
      if (r?.status === 200) remember(key, v, r.body.toString("utf8"));
    }
    await workOutLongReports(v);
  }
  // Once after a start and once per new day: the long reports are built, so the destinations of the
  // sessions finished since are worked out and saved before anyone waits for them (UU-C-343).
  let longReportsFor = null;
  async function workOutLongReports(v) {
    const day = todayKey();
    if (longReportsFor === day || !viewpool.available()) return;
    longReportsFor = day;
    for (const period of ["30d", "90d"]) await viewpool.request(`/api/report?period=${period}`, v).catch(() => null);
  }
  function prewarmOverview() {
    setTimeout(() => prewarmSlow().catch((err) => logError("prewarm slow pages", err)), 2000).unref?.();
    try {
      const date = todayKey();
      const key = `/api/findings?date=${date}`;
      if (memo.get(key)?.v === memoVersion) return;
      // On a view worker when there is one, so this thread stays free (UU-C-210).
      if (viewpool.available()) {
        const v = memoVersion;
        viewpool
          .request(key, v)
          .then((r) => r.status === 200 && remember(key, v, r.body.toString("utf8")))
          .catch(() => {});
        return;
      }
      memo.set(key, { v: memoVersion, body: JSON.stringify(buildOverview(date)) });
    } catch (err) {
      logError("prewarm overview", err);
    }
  }
  function remember(key, v, text) {
    if (v !== memoVersion) return;
    if (memo.size >= 200) memo.clear();
    memo.set(key, { v, body: text });
  }
  function middleware(req, res, next) {
    // A view worker remembers nothing itself: the main thread keeps the answers (UU-C-210).
    if (VIEW_WORKER) return next();
    if (req.method !== "GET") {
      res.on("finish", dataChanged);
      return next();
    }
    if (!MEMO_PATHS.has(req.path)) return next();
    const key = req.originalUrl;
    const hit = memo.get(key);
    if (hit && slowPages.has(key)) noteSlow(key, 0);
    if (hit && hit.v === memoVersion) return res.set("X-NetLens-Cache", "hit").type("json").send(hit.body);
    const v = memoVersion;
    const here = () => {
      const json = res.json.bind(res);
      res.json = (body) => {
        if (res.statusCode !== 200 || v !== memoVersion) return json(body);
        const text = JSON.stringify(body);
        remember(key, v, text);
        return res.type("json").send(text);
      };
      next();
    };
    // Built on a view worker while this thread keeps answering everything else (UU-C-210). A
    // client error (400) is the answer; anything worse is built here instead.
    if (!viewpool.available()) return here();
    const asked = Date.now();
    viewpool
      .request(key, v)
      .then((r) => {
        noteSlow(key, Date.now() - asked);
        if (r.status >= 500) throw new Error(`view worker answered ${r.status}`);
        if (r.status === 200) remember(key, v, r.body.toString("utf8"));
        if (r.timing) res.set("Server-Timing", r.timing);
        res.status(r.status).set("X-NetLens-View", "worker").type(r.type || "json").send(r.body);
      })
      .catch((err) => {
        viewpool.noteFailure(key, err);
        if (!res.headersSent) here();
      });
  }
  // An answer for the server itself (messages, the weekly report): remembered, or from a view worker
  // so this thread stays free, or built here.
  async function ask(key, build) {
    const v = memoVersion;
    const hit = memo.get(key);
    if (hit?.v === v) return JSON.parse(hit.body);
    if (viewpool.available()) {
      const r = await viewpool.request(key, v).catch(() => null);
      if (r?.status === 200) {
        remember(key, v, r.body.toString("utf8"));
        return JSON.parse(r.body.toString("utf8"));
      }
    }
    return build();
  }
  return { dataChanged, middleware, ask };
}
