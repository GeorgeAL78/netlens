// The local time in front of every console line, and the same lines in logs/netlens.log (UU-C-370).
// Imported before anything else that prints.
import { appendRotating } from "./log.js";

let zone;
const make = () => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "medium" });
let format = make();
export function setZone(tz) {
  try {
    zone = tz || undefined;
    format = make();
  } catch {
    zone = undefined;
    format = make();
  }
}
// "2026-12-28 23:36:54", in NetLens' timezone.
export const local = (ms) => format.format(new Date(ms));

export function startStamps() {
  if (console.stamped) return;
  console.stamped = true;
  for (const [level, mark] of [["log", ""], ["warn", "warning: "], ["error", "error: "]]) {
    const print = console[level].bind(console);
    console[level] = (...args) => {
      const at = local(Date.now());
      print(at, ...args);
      try {
        appendRotating("netlens.log", `${at} ${mark}${args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`);
      } catch {
        /* the console has it */
      }
    };
  }
}
// Only for the server itself, not for tests and scripts that import a part of it.
if (/[\\/]index\.js$/.test(process.argv[1] || "")) startStamps();
