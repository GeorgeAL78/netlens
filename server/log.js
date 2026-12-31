import fs from "node:fs";
import path from "node:path";
import { logsDir } from "./paths.js";

// Every log keeps at most 100 KB: at 50 KB the file becomes "<name>.1", replacing the one before
// (UU-C-370).
export const PART_BYTES = 50 * 1024;

function tail(file, bytes) {
  const buf = fs.readFileSync(file).subarray(-bytes);
  const nl = buf.indexOf(10);
  return buf.length < bytes || nl < 0 ? buf : buf.subarray(nl + 1);
}

export function appendRotating(name, line, dir = logsDir()) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const text = Buffer.from(redact(line)).subarray(0, PART_BYTES);
  const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
  if (size && size + text.length > PART_BYTES) {
    // Not a rename: a log from before this limit can be far larger.
    fs.writeFileSync(`${file}.1`, tail(file, PART_BYTES));
    fs.writeFileSync(file, text);
  } else fs.appendFileSync(file, text);
}

function redact(text) {
  return String(text || "")
    .replace(/X-API-KEY["\s:=]+[^\s"]+/gi, "X-API-KEY=***")
    .replace(/api[_-]?key["\s:=]+[^\s"]+/gi, "apiKey=***");
}

export function logLine(level, source, message, extra) {
  const payload = extra != null ? ` ${redact(typeof extra === "string" ? extra : JSON.stringify(extra))}` : "";
  const line = `${new Date().toISOString()} [${level}] [${source}] ${redact(message)}${payload}\n`;
  appendRotating("error.log", line);
}

export function logError(source, err, extra) {
  const message = err?.stack || err?.message || String(err);
  logLine("error", source, message, extra);
  console.error(source, err?.message || err);
}
