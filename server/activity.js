// What NetLens does by itself in the background, in plain words (UU-C-369): Settings › Activity log.
// Each entry also goes to the console (the container's log). Errors with their detail stay in
// logs/error.log. Never put a key, a password or a device's address in here.
import * as db from "./db.js";
import { VIEW_WORKER } from "./role.js";

const KEEP_MS = 90 * 86400e3;
export const KINDS = ["app", "direction", "history", "names", "unifi"];

function write(row, quiet) {
  if (VIEW_WORKER) return;
  try {
    db.saveActivity(row);
  } catch (err) {
    console.error("activity log", err.message);
  }
  if (!quiet) console.log(`${row.kind}: ${row.text}`);
}

// One thing that happened. `level`: "info" | "warn".
export function note(kind, text, { level = "info", now = Date.now() } = {}) {
  write({ key: `${kind}:${now}:${Math.random().toString(36).slice(2, 7)}`, kind, text, state: "done", level, started: now, updated: now });
}

// Work that takes a while: one entry that moves on. `key` finds it again after a restart.
// { done, total } gives the bar on the page; only the start and the end go to the console.
export function progress(kind, key, text, { done = 0, total = 0, state = "running", level = "info", now = Date.now() } = {}) {
  const old = db.activityByKey(key);
  const again = old?.state === "running";
  write({ key, kind, text, state, level, done, total, started: old?.started ?? now, updated: now }, again && state === "running");
}

export function prune(now = Date.now()) {
  db.pruneActivity(now - KEEP_MS);
}
export const list = (limit = 200) => db.activityList(limit);
