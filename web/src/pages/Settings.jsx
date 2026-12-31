import Statistics from "../shared/Statistics.jsx";
import { useEffect, useState } from "react";
import { ago, api, href, useApi } from "../lib.js";
import { AccountSettings, SettingsSection } from "../shared/Setup.jsx";

// Settings as a page (UU-C-087): one section at a time, picked in the list on the left (UU-C-355).
// The address names it (?s=login).

const SECTIONS = [
  ["console", "UniFi console"],
  ["general", "General"],
  ["login", "Login"],
  ["data", "Updates"],
  ["names", "Address names"],
  ["history", "History"],
  ["adblock", "Ad-block counts"],
  ["access", "API & AI"],
  ["stats", "UniFi statistics"],
  ["log", "Activity log"],
];

function Console() {
  const [s, setS] = useState(null);
  const [apiKey, setApiKey] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/settings").then(setS).catch((e) => setMsg(e.message));
  }, []);
  async function save(test) {
    setBusy(true);
    setMsg("");
    try {
      if (!test) {
        const body = { host: s.host, site: s.site };
        if (apiKey) body.apiKey = apiKey;
        await api("/api/settings", { method: "PUT", body: JSON.stringify(body) });
        setApiKey("");
      }
      const res = await fetch("/api/clients?scope=online");
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`UniFi did not answer: ${j.error || res.statusText}`);
      setMsg(`${test ? "Connected" : "Saved and connected"} — ${j.onlineCount ?? j.clients?.length ?? 0} devices online.`);
    } catch (err) {
      setMsg(err.message);
    } finally {
      setBusy(false);
    }
  }
  if (!s) return <SettingsSection icon="console" title="UniFi console" hint="Loading…" />;
  return (
    <SettingsSection icon="console" title="UniFi console" hint="Where NetLens reads your network from, with a local API key (UniFi Network → Integrations; on older versions under Settings → Control Plane).">
      <div className="setup-row">
        <label>
          Console address
          <input value={s.host || ""} onChange={(e) => setS({ ...s, host: e.target.value })} placeholder="192.168.1.1" />
        </label>
        <label>
          Site
          <input value={s.site || ""} onChange={(e) => setS({ ...s, site: e.target.value })} placeholder="default" />
        </label>
      </div>
      <label>
        API key
        <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={s.hasApiKey ? "Stored — leave empty to keep" : "Paste your UniFi API key"} autoComplete="off" />
      </label>
      <div className="account-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => save(true)}>Test connection</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => save(false)}>Save</button>
      </div>
      {msg && <p className="setup-dim">{msg}</p>}
    </SettingsSection>
  );
}

function Data() {
  const { data, reload } = useApi("/api/cache", 30000);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  async function run(path, label, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(label);
    setMsg("");
    try {
      await api(path, { method: "POST", body: JSON.stringify({}) });
      setMsg(`${label}: done.`);
      reload();
    } catch (err) {
      setMsg(err.message);
    } finally {
      setBusy("");
    }
  }
  const gaps = data?.gaps?.length || 0;
  // How often NetLens reads UniFi (UU-C-144).
  const [every, setEvery] = useState("");
  useEffect(() => {
    if (data?.snapshotMinutes && every === "") setEvery(String(data.snapshotMinutes));
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  async function saveEvery() {
    setMsg("");
    try {
      const r = await api("/api/settings", { method: "PUT", body: JSON.stringify({ snapshotMinutes: every }) });
      setEvery(String(r.snapshotMinutes));
      setMsg(`NetLens now reads UniFi every ${r.snapshotMinutes} minute${r.snapshotMinutes === 1 ? "" : "s"}.`);
      reload();
    } catch (err) {
      setMsg(err.message);
    }
  }
  // Network map grouping (UU-C-165).
  const [group, setGroup] = useState(null);
  useEffect(() => {
    api("/api/settings").then((x) => setGroup(x.groupGuests !== false)).catch(() => {});
  }, []);
  async function saveGroup(v) {
    setGroup(v);
    await api("/api/settings", { method: "PUT", body: JSON.stringify({ groupGuests: v }) }).catch(() => {});
  }
  return (
    <SettingsSection icon="sliders" title="Updates" hint="How often NetLens reads UniFi by itself, and buttons for catching up by hand. UniFi keeps time detail in 5-minute steps, so reading more often only makes the newest numbers fresher.">
      <div className="setup-row">
        <label>
          Read UniFi every (minutes)
          <input inputMode="numeric" value={every} onChange={(e) => setEvery(e.target.value.replace(/\D/g, ""))} placeholder="5" disabled={!data} />
        </label>
        <div style={{ alignSelf: "flex-end" }}>
          <button type="button" className="btn primary" onClick={saveEvery} disabled={!data || !every || every === String(data?.snapshotMinutes)}>Save</button>
        </div>
      </div>
      <label className="small" style={{ display: "flex", flexDirection: "row", gap: 10, alignItems: "center", textTransform: "none", letterSpacing: 0, fontSize: 13.5 }}>
        <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={group !== false} disabled={group == null} onChange={(e) => saveGroup(e.target.checked)} />
        On the Network map, put virtual machines and containers under the device that runs them
      </label>
      <div className="kv">
        <div><span>Last update</span><span>{ago(data?.fetchedAt)}</span></div>
        <div><span>Usage detail kept</span><span>{data?.retainDays ?? 30} days</span></div>
        <div><span>Events and samples kept</span><span>90 days</span></div>
        <div><span>Days missing</span><span className={gaps ? "warn" : ""}>{gaps || "none"}</span></div>
      </div>
      <div className="account-actions">
        <button type="button" className="btn" disabled={!!busy} onClick={() => run("/api/cache/delta", "Fetch new data")}>{busy === "Fetch new data" ? "Fetching…" : "Fetch new data now"}</button>
        <button type="button" className="btn" disabled={!!busy || !gaps} onClick={() => run("/api/cache/backfill", "Fetch missing days")}>Fetch missing days{gaps ? ` (${gaps})` : ""}</button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => run("/api/cache/refetch", "Refetch everything", "Re-read the last 8 days from UniFi? This takes a few minutes.")}>Refetch last 8 days</button>
      </div>
      {msg && <p className="setup-dim">{msg}</p>}
    </SettingsSection>
  );
}

// Optional lookups for addresses UniFi could not name (UU-C-367).
function AddressNames() {
  const [on, setOn] = useState(null);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    api("/api/settings").then((x) => setOn(x.nameAddresses === true)).catch((e) => setMsg(e.message));
  }, []);
  async function save(v) {
    setMsg("");
    try {
      const r = await api("/api/settings", { method: "PUT", body: JSON.stringify({ nameAddresses: v }) });
      setOn(r.nameAddresses === true);
      setMsg(r.nameAddresses ? "On. The busiest addresses get their names over the next updates." : "Off. The names looked up so far were deleted.");
    } catch (err) {
      setMsg(err.message);
    }
  }
  return (
    <SettingsSection icon="sliders" title="Address names" hint="Some connections reach UniFi without a name, only an address. NetLens can say which network the address belongs to by itself. With this on, it also looks up the server's own name and who registered the address, so Activity › Sites can say more.">
      <label className="small" style={{ display: "flex", flexDirection: "row", gap: 10, alignItems: "center", textTransform: "none", letterSpacing: 0, fontSize: 13.5 }}>
        <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={on === true} disabled={on == null} onChange={(e) => save(e.target.checked)} />
        Look up addresses without a name
      </label>
      <p className="setup-dim">
        This sends those addresses, over HTTPS, to rdap.net, the internet registries it points to, and Cloudflare's or Google's DNS. They learn which servers someone on your network contacted, not which device. Each answer is kept for 30 days.
      </p>
      {msg && <p className="setup-dim">{msg}</p>}
    </SettingsSection>
  );
}

function AdBlock() {
  const [s, setS] = useState(null);
  const [port, setPort] = useState("");
  const [msg, setMsg] = useState("");
  const status = useApi("/api/siem", 30000);
  useEffect(() => {
    api("/api/settings").then((x) => {
      setS(x);
      setPort(x.siemPort || "");
    });
  }, []);
  async function save() {
    setMsg("");
    try {
      await api("/api/settings", { method: "PUT", body: JSON.stringify({ siemPort: port }) });
      setMsg(port ? `Listening on ${port}.` : "Listener turned off.");
      status.reload();
    } catch (err) {
      setMsg(err.message);
    }
  }
  const st = status.data;
  return (
    <SettingsSection icon="shield" title="Ad-block counts (optional)" hint="Only for counting ads UniFi's ad blocker stopped — everything else works without this. Point UniFi's CyberSecure → Traffic Logging → SIEM Server at this server and port. Clear the port to turn the listener off.">
      <div className="setup-row">
        <label>
          Listen on port
          <input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} placeholder="empty = off" disabled={!s} />
        </label>
        <label>
          Status
          <input readOnly value={st ? (st.error ? `Problem: ${st.error}` : st.listening ? `Listening on ${st.port}${st.lastReceivedAt ? ` · last message ${ago(st.lastReceivedAt)}` : " · nothing received yet"}` : "Not listening") : "…"} />
        </label>
      </div>
      <div className="account-actions">
        <button type="button" className="btn primary" onClick={save} disabled={!s}>Save</button>
      </div>
      {msg && <p className="setup-dim">{msg}</p>}
    </SettingsSection>
  );
}

// A read-only access key for scripts and assistants (UU-C-204). Shown once; replacing it or
// turning it off stops the old one at once.
function AccessKey() {
  const [s, setS] = useState(null);
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  // Read only, or read and the safe changes (UU-C-227).
  const [scope, setScope] = useState("read");
  useEffect(() => {
    api("/api/settings").then((x) => {
      setS(x);
      if (x.accessKeyScope) setScope(x.accessKeyScope);
    }).catch((e) => setMsg(e.message));
  }, []);
  async function make() {
    if (s?.accessKeyCreated && !window.confirm("Replace the access key? The old one stops working at once.")) return;
    setMsg("");
    try {
      const r = await api("/api/access-key", { method: "POST", body: JSON.stringify({ scope }) });
      setKey(r.key);
      setS((x) => ({ ...x, accessKeyCreated: r.created, accessKeyScope: r.scope }));
    } catch (e) {
      setMsg(e.message);
    }
  }
  async function remove() {
    if (!window.confirm("Turn the access key off? Anything using it loses access at once.")) return;
    setMsg("");
    try {
      await api("/api/access-key", { method: "DELETE" });
      setKey("");
      setS((x) => ({ ...x, accessKeyCreated: null, accessKeyScope: null }));
      setMsg("Access key turned off.");
    } catch (e) {
      setMsg(e.message);
    }
  }
  const noLogin = s && !s.hasPassword;
  const origin = window.location.origin;
  const scopeText = (sc) => (sc === "full" ? "read and make safe changes" : "read only");
  return (
    <SettingsSection icon="shield" title="API and AI access" hint="Lets a script or an AI assistant use NetLens: every page's data as JSON, and with a full key the safe changes — rename a device, set where a VM runs, check a device, manage alerts, hide findings, refresh. No key can block devices, change settings, the password or this key, or import or export history.">
      <div className="kv">
        <div><span>MCP (Claude and other assistants)</span><span className="mono">{origin}/mcp</span></div>
        <div><span>REST, described</span><span className="mono"><a href="/api/openapi.json" target="_blank" rel="noreferrer">{origin}/api/openapi.json</a></span></div>
      </div>
      {noLogin ? (
        <p className="setup-dim">There is no login password, so the API and the MCP endpoint are open to anyone on your network, with the safe changes. Set a password to require a key.</p>
      ) : (
        <>
          <p className="setup-dim">Send the key as the header Authorization: Bearer &lt;key&gt; — in an assistant, add a custom connector with the MCP address above and that header. {!s ? "…" : s.accessKeyCreated ? `A key is on (${scopeText(s.accessKeyScope)}), made ${new Date(s.accessKeyCreated).toLocaleDateString()}.` : "No key yet."}</p>
          <div className="seg" role="radiogroup" aria-label="What the key may do">
            <button type="button" role="radio" aria-checked={scope === "read"} className={scope === "read" ? "on" : ""} onClick={() => setScope("read")}>Read only</button>
            <button type="button" role="radio" aria-checked={scope === "full"} className={scope === "full" ? "on" : ""} onClick={() => setScope("full")}>Read and safe changes</button>
          </div>
          {key && (
            <div className="setup-row">
              <label>
                Your key — copy it now, it is not shown again
                <input readOnly value={key} onFocus={(e) => e.target.select()} />
              </label>
            </div>
          )}
          <div className="account-actions">
            <button type="button" className="btn primary" onClick={make} disabled={!s}>{s?.accessKeyCreated ? (s.accessKeyScope === scope ? "Replace key" : `Replace with a ${scope === "full" ? "full" : "read-only"} key`) : "Make a key"}</button>
            {key && navigator.clipboard && <button type="button" className="btn" onClick={() => navigator.clipboard.writeText(key).then(() => setMsg("Copied."))}>Copy</button>}
            {s?.accessKeyCreated && <button type="button" className="btn" onClick={remove}>Turn off</button>}
          </div>
        </>
      )}
      {msg && <p className="setup-dim">{msg}</p>}
    </SettingsSection>
  );
}

// What NetLens does by itself (UU-C-369), the newest first; running work moves while you watch.
function ActivityLog() {
  const [busy, setBusy] = useState(false);
  const { data, error } = useApi("/api/activity", busy ? 3000 : 20000);
  const rows = data?.entries || [];
  const running = rows.some((e) => e.state === "running");
  useEffect(() => setBusy(running), [running]);
  const when = (ms) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <SettingsSection icon="sliders" title="Activity log" hint="What NetLens does by itself in the background: updates of NetLens, corrections to past days, lookups. Kept for 90 days.">
      {error && <p className="setup-dim">{error}</p>}
      <div className="kv">
        {rows.map((e) => (
          <div key={e.key} style={{ justifyContent: "flex-start" }}>
            <span className="dim mono" style={{ flex: "none", width: 132 }}>{when(e.state === "running" ? e.started : e.updated)}</span>
            <span className={e.level === "warn" ? "warn" : ""} style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
              {e.text}
              {e.state === "running" && (
                <>
                  <progress value={e.done} max={e.total || 1} style={{ display: "block", width: "100%", margin: "6px 0 2px" }} />
                  <span className="dim small">{e.done} of {e.total} done</span>
                </>
              )}
            </span>
          </div>
        ))}
        {data && !rows.length && <div><span className="dim">Nothing yet.</span></div>}
      </div>
      <p className="setup-dim">The technical log, with a time on every line, is in the container's console and in logs/netlens.log; errors are in logs/error.log. Each keeps at most 100 KB.</p>
    </SettingsSection>
  );
}

export default function Settings({ route, version }) {
  const [tz, setTz] = useState(null);
  const open = SECTIONS.some(([id]) => id === route.query.s) ? route.query.s : "console";
  async function saveTz(z) {
    setTz(z);
    await api("/api/settings", { method: "PUT", body: JSON.stringify({ tz: z }) }).catch(() => {});
  }
  return (
    <div className="page narrow">
      <h1>Settings</h1>
      <div className="settings-split">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map(([id, label]) => (
            <a key={id} href={href("settings", null, { s: id })} className={`btn ${open === id ? "on" : ""}`} aria-current={open === id ? "page" : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <main className="settings-page">
          {open === "console" && <Console />}
          {["general", "login", "history"].includes(open) && <AccountSettings key={open} only={open} tz={tz} onTz={saveTz} />}
          {open === "data" && <Data />}
          {open === "names" && <AddressNames />}
          {open === "adblock" && <AdBlock />}
          {open === "access" && <AccessKey />}
          {open === "stats" && <SettingsSection icon="chart" title="UniFi statistics" hint="UniFi's own list, and what the last UniFi update changed in it."><Statistics /></SettingsSection>}
          {open === "log" && <ActivityLog />}
        </main>
      </div>
      <span className="dim small">
        NetLens {version ? (/^\d/.test(version) ? `v${version}` : version) : ""} · AGPL-3.0 ·{" "}
        <a href="https://github.com/GeorgeAL78/netlens" target="_blank" rel="noreferrer">Source code</a>
      </span>
    </div>
  );
}
