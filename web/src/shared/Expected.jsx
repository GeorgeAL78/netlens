import { useState } from "react";
import { api, href, shortDate } from "../lib.js";

// An outside address (UU-C-394): what others know about it, and marking it as expected.
const SITES = [
  ["AbuseIPDB", (ip) => `https://www.abuseipdb.com/check/${ip}`],
  ["VirusTotal", (ip) => `https://www.virustotal.com/gui/ip-address/${ip}`],
  ["Shodan", (ip) => `https://www.shodan.io/host/${ip}`],
];
export function LookUp({ ip }) {
  return (
    <span className="small dim">
      Look up {ip}:{" "}
      {SITES.map(([name, url], i) => <span key={name}>{i ? " · " : ""}<a href={url(encodeURIComponent(ip))} target="_blank" rel="noopener noreferrer">{name}</a></span>)}
    </span>
  );
}

export const saveExpected = (body) => api("/api/threats/expected", { method: "POST", body: JSON.stringify(body) });

export function MarkExpected({ ip, entry, onDone }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const run = (body) => saveExpected(body).then(() => (setOpen(false), setErr(""), onDone())).catch((e) => setErr(e.message));
  if (entry) {
    return (
      <div className="note stack">
        <span>{ip} is marked as expected{entry.reason ? `: “${entry.reason}”` : ""}.</span>
        <button className="btn small" style={{ alignSelf: "flex-start" }} onClick={() => run({ ip, expected: false })}>Count it again</button>
        {err && <span className="bad small" role="alert">{err}</span>}
      </div>
    );
  }
  if (!open) return <button className="btn small" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)}>Mark {ip} as expected</button>;
  return (
    <form className="stack" style={{ gap: 8 }} onSubmit={(e) => (e.preventDefault(), run({ ip, reason }))}>
      <span className="muted small">It stops counting on Overview, in messages and in the figures here. UniFi still blocks it, and you can undo this.</span>
      <input className="field" autoFocus maxLength={200} aria-label="Why it is expected" placeholder="Why? For example: a Google server on a shared list" value={reason} onChange={(e) => setReason(e.target.value)} />
      <span className="chips"><button className="btn small primary">Mark as expected</button><button type="button" className="btn small" onClick={() => setOpen(false)}>Cancel</button></span>
      {err && <span className="bad small" role="alert">{err}</span>}
    </form>
  );
}

export function ExpectedList({ list, onDone }) {
  if (!list?.length) return null;
  return (
    <details className="card">
      <summary className="small">Expected addresses ({list.length})</summary>
      <div className="rows">
        {list.map((x) => (
          <div key={x.ip} className="row expected-row" style={{ cursor: "default" }}>
            <a className="mono small" href={href("security", null, { ip: x.ip, r: "90d" })}>{x.ip}</a>
            <span className="small">{x.reason || <span className="dim">No reason given</span>}<span className="dim"> · since {shortDate(x.at)}</span></span>
            <button className="btn small" onClick={() => saveExpected({ ip: x.ip, expected: false }).then(onDone).catch(() => onDone())}>Count again</button>
          </div>
        ))}
      </div>
    </details>
  );
}
