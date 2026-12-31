// Rebuilds server/data/oui.tsv.gz from the IEEE's own public listings (UU-C-372).
//
//   node scripts/build-oui.mjs            # downloads the four files
//   node scripts/build-oui.mjs <folder>   # or reads oui.csv, mam.csv, oui36.csv and iab.csv there
//
// Each row becomes "<prefix in hex><TAB><maker>"; a prefix of 6, 7 or 9 digits is a 24, 28 or
// 36 bit block.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const SITE = "https://standards-oui.ieee.org";
const LISTS = ["oui/oui.csv", "oui28/mam.csv", "oui36/oui36.csv", "iab/iab.csv"];

// CSV with quoted fields, which may hold commas, doubled quotes and line breaks.
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c !== "\r") field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

// Many makers registered in capitals: "HUAWEI TECHNOLOGIES CO.,LTD" -> "Huawei Technologies Co.,Ltd".
// Words of up to three letters stay, being mostly initials (ABB, TCL), except the usual endings.
export function tidyName(name) {
  const s = String(name || "").replace(/\s+/g, " ").trim();
  if (/[a-z]/.test(s)) return s;
  return s.replace(/\p{L}+/gu, (w) => (w.length > 3 || /^(LTD|INC|LLC|PVT|PTY|CO|AND|OF|THE)$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w));
}

export function rowsOf(texts) {
  const makers = new Map();
  for (const text of texts) {
    const [head, ...rows] = parseCsv(text);
    if (head?.[1] !== "Assignment" || head?.[2] !== "Organization Name") throw new Error("not an IEEE listing");
    for (const [, block, name] of rows) {
      const prefix = String(block || "").toLowerCase();
      // 00:00:00 is an empty address far more often than a Xerox.
      if (!/^([0-9a-f]{6}|[0-9a-f]{7}|[0-9a-f]{9})$/.test(prefix) || /^0+$/.test(prefix)) continue;
      const maker = tidyName(name);
      // The IEEE's own rows only say that the block is handed out in smaller pieces.
      if (!maker || /^(private|ieee registration authority)$/i.test(maker)) continue;
      // A few old blocks are listed twice: the first stays.
      if (!makers.has(prefix)) makers.set(prefix, maker);
    }
  }
  return [...makers].sort(([a], [b]) => (a < b ? -1 : 1)).map((r) => r.join("\t"));
}

async function main() {
  const folder = process.argv[2];
  const texts = [];
  for (const list of LISTS) {
    if (folder) texts.push(fs.readFileSync(path.join(folder, path.basename(list)), "utf8"));
    else {
      const res = await fetch(`${SITE}/${list}`);
      if (!res.ok) throw new Error(`${list}: HTTP ${res.status}`);
      texts.push(await res.text());
    }
  }
  const rows = rowsOf(texts);
  if (rows.length < 50000) throw new Error(`only ${rows.length} rows: is a listing incomplete?`);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const out = path.join(root, "server", "data", "oui.tsv.gz");
  fs.writeFileSync(out, zlib.gzipSync(rows.join("\n"), { level: 9 }));
  console.log(`${rows.length} prefixes, ${(fs.statSync(out).size / 1e6).toFixed(2)} MB -> ${path.relative(root, out)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
