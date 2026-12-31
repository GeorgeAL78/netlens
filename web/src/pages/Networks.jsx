import { bytes, duration, go, href, rate, shortDate, useApi } from "../lib.js";
import { Bytes, Failed, Loading, Meter, Split } from "../ui.jsx";

// Networks (UU-C-380): data per network and Wi-Fi name, every address, and VPNs (UU-C-378).
const BAND = { "2g": "2.4", "5g": "5", "6g": "6", na: "5", ng: "2.4" };
const HOW = { reserved: "Reserved", auto: "Automatic", own: "Set on the device" };
const VPN = { server: "VPN server", teleport: "Teleport", client: "VPN client", site: "Site-to-site", sdwan: "SD-WAN" };
const STATE = { CONNECTING: "Connecting", CONNECTION_FAILED: "Failed", DISCONNECTED: "Not connected", UNKNOWN: "Not known" };
const RANGES = [["1", "Today"], ["7", "7 days"], ["30", "30 days"]];
const both = (c) => (c.down == null && c.up == null ? "–" : `↓ ${bytes(c.down || 0)} ↑ ${bytes(c.up || 0)}`);

function Vpn({ v }) {
  const setUp = v.vpns.filter((x) => x.enabled);
  const live = v.connected.filter((c) => c.active);
  const past = v.sessions.filter((s) => s.ended);
  return (
    <section className="card" aria-label="VPN">
      <div className="card-head">
        <h2 style={{ fontSize: 16 }}>VPN</h2>
        <span className={live.length ? "ok small" : "dim small"}>{live.length ? `${live.length} connected now` : setUp.length ? "Nobody connected now" : "Not in use"}</span>
      </div>
      {!v.vpns.length && <span className="muted small">No VPN is set up in UniFi. A VPN server, a VPN client, a site-to-site tunnel, SD-WAN or Teleport shows here with who is connected and how much data went through.</span>}
      {v.vpns.length > 0 && (
        <div className="rows">
          {v.vpns.map((x) => {
            const mine = v.connected.filter((c) => c.vpn === x.id);
            const up = mine.filter((c) => c.active);
            const people = x.kind === "server" || x.kind === "teleport";
            return (
              <div key={x.id} className="stack vpn-one">
                <div className="row vpn-row" style={{ cursor: "default" }}>
                  <span className="stack"><span>{x.name}</span><span className="dim small">{VPN[x.kind]}{x.type !== x.name && x.type !== VPN[x.kind] ? ` · ${x.type}` : ""}</span></span>
                  <span className={up.length ? "ok small" : "dim small"}>
                    {!x.enabled ? "Off" : people ? (up.length ? `${up.length} connected` : "On, nobody connected") : up.length ? "Connected" : STATE[mine[0]?.state] || "Not connected"}
                  </span>
                </div>
                {up.map((c) => (
                  <div key={c.id} className="row vpn-row vpn-who" style={{ cursor: "default" }}>
                    <span className="stack">
                      {people && <span>{c.name}</span>}
                      <span className="dim small">{c.since ? `since ${shortDate(c.since)}` : "now"}{c.remoteIp ? ` · ${people ? "from" : "to"} ${c.remoteIp}` : ""}</span>
                    </span>
                    <span className="mono small">{both(c)}{c.downRate || c.upRate ? <span className="dim block">{rate(((c.downRate || 0) + (c.upRate || 0)) / 125)}</span> : null}</span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {v.users?.length > 0 && (
        <div className="stack vpn-users">
          <h3 className="small dim">Who may connect</h3>
          <div className="rows">
            {[...v.users].sort((a, b) => b.online - a.online || (b.last || 0) - (a.last || 0)).map((u) => {
              const old = !u.online && Date.now() - (u.last || u.first) > 60 * 86400e3;
              return (
                <div key={u.id} className="row vpn-row" style={{ cursor: "default" }}>
                  <span className="stack"><span>{u.name}</span><span className="dim small">{[v.vpns.find((x) => x.id === u.vpn)?.name || u.type, u.ip].filter(Boolean).join(" · ")}</span></span>
                  <span className={`small ${u.online ? "ok" : old ? "warn" : "dim"}`}>{u.online ? "Connected now" : u.last ? `Last ${shortDate(u.last)}` : `Not seen since ${shortDate(u.first)}`}</span>
                </div>
              );
            })}
          </div>
          <span className="dim small">Remove someone who no longer needs it in UniFi: Settings › VPN.</span>
        </div>
      )}
      {past.length > 0 && (
        <details>
          <summary className="small">Earlier connections ({past.length})</summary>
          <div className="rows">
            {past.slice(0, 50).map((s) => (
              <div key={`${s.kind}${s.id}${s.started}`} className="row vpn-row" style={{ cursor: "default" }}>
                <span className="stack"><span>{s.name}</span><span className="dim small">{s.via !== s.name ? `${s.via} · ` : ""}{shortDate(s.started)} · {duration(Math.max(60, (s.ended - s.started) / 1000))}</span></span>
                <span className="mono small">{both(s)}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

// What a rule on the way changes: "blocked every day 23:00–07:00", "some addresses allowed".
const exception = (s) => `${s.part ? `some apps, addresses or ports ${s.open ? "allowed" : "blocked"}` : s.open ? "allowed" : "blocked"}${s.when ? ` ${s.when}` : ""}`;

function Way({ name, way }) {
  return (
    <span className="stack reach-way">
      <span className={way.open == null ? "dim" : ""}>
        <span className={way.open ? "ok" : way.open === false ? "bad" : "dim"} aria-hidden="true">{way.open ? "✓" : way.open === false ? "✕" : "?"}</span>{" "}
        {name ? `${name}${way.open === false ? ": no" : way.open == null ? ": not known" : ""}` : way.open ? "Yes" : way.open === false ? "No" : "Not known"}
      </span>
      {way.by && <span className="dim small">by “{way.by}”</span>}
      {way.sometimes.map((s, i) => <span key={i} className="dim small">{exception(s)} (“{s.rule}”)</span>)}
    </span>
  );
}

// Who can reach what (UU-C-393): one row per network, worked out from the firewall rules.
function Reach({ r }) {
  const single = r.rows.some((n) => n.internet.devices || n.others.some((o) => o.devices));
  return (
    <section className="card" aria-label="Who can reach what">
      <div className="card-head">
        <h2 style={{ fontSize: 16 }}>Who can reach what</h2>
        <a className="end small" href={href("firewall")}>Firewall rules</a>
      </div>
      {r.notes.map((t) => <span key={t} className="warn small">{t}</span>)}
      {r.allOpen && <span className="muted small">Nothing keeps these networks apart: a device on one can open connections to devices on the others.</span>}
      <div className="scroll-x">
        <table className="t reach">
          <thead><tr><th>Devices on</th><th>Reach other networks</th><th>Internet</th><th>Find devices on other networks</th><th>DNS servers</th></tr></thead>
          <tbody>
            {r.rows.map((n) => (
              <tr key={n.id}>
                <td>
                  <span className="stack">
                    <span>{n.name}</span>
                    {n.deviceIsolation && <span className="dim small">wired devices kept apart from each other</span>}
                    {n.wifiApart.length > 0 && <span className="dim small">devices on Wi-Fi {n.wifiApart.join(", ")} kept apart from each other</span>}
                  </span>
                </td>
                <td data-label="Reach other networks">{n.others.length ? <span className="stack">{n.others.map((o) => <Way key={o.name} name={o.name} way={o} />)}</span> : <span className="dim">No other network</span>}</td>
                <td data-label="Internet"><Way way={n.internet} /></td>
                <td data-label="Find devices on other networks">{n.discovery == null ? <span className="dim">Not known</span> : n.discovery ? "Yes" : "No"}</td>
                <td data-label="DNS servers">{!n.dhcp || n.dns === undefined ? <span className="dim">Not known</span> : n.dns === null ? "The gateway" : n.dns.length ? <span className="mono">{n.dns.join(", ")}</span> : <span className="dim">None given</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="dim small">
        {r.rules ? "Worked out from your UniFi firewall rules, read once an hour. " : "NetLens has no firewall rules from UniFi, so only the network's own switches count here. "}
        Answers always get back.{single ? " Rules for single devices are not in this table." : ""}
      </span>
    </section>
  );
}

function Net({ n, total }) {
  const full = n.range?.max ? n.range.used / n.range.max : 0;
  return (
    <section className="card" aria-label={n.name}>
      <div className="card-head">
        <h2 style={{ fontSize: 16 }}>{n.name}</h2>
        <span className="dim small">
          {[n.subnet, n.vlan ? `VLAN ${n.vlan}` : null, n.wifi.length ? `Wi-Fi: ${n.wifi.join(", ")}` : null, n.isolated ? "kept apart" : null, n.internet === false ? "no internet" : null, n.gone && n.id !== "unknown" ? "no longer set up" : null].filter(Boolean).join(" · ")}
        </span>
        <span className="end mono net-sum"><Bytes n={n.bytes} /><Split down={n.down} up={n.up} /></span>
      </div>
      {n.bytes > 0 && <Meter share={n.bytes / total} />}
      <span className="dim small">
        {n.devices} device{n.devices === 1 ? "" : "s"} used it{n.gone ? "" : ` · ${n.online} online now`}
        {n.range?.max ? <span className={full >= 0.8 ? "warn" : ""}>{` · ${n.range.used ?? "?"} of ${n.range.max} addresses handed out`}</span> : null}
      </span>
      {n.addresses.length > 0 && (
        <details>
          <summary className="small">Addresses ({n.addresses.length})</summary>
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Address</th><th>Device</th><th>How</th></tr></thead>
              <tbody>
                {n.addresses.map((a) => (
                  <tr key={a.mac + a.ip}>
                    <td className="mono">{a.ip}</td>
                    <td><a href={href("device", a.mac)}>{a.name || "Unnamed device"}</a>{!a.online && <span className="dim small"> · offline</span>}</td>
                    <td className="dim small">{HOW[a.how]}{a.wants ? `, but ${a.wants} is reserved for it` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}

export default function Networks({ route }) {
  const days = RANGES.some(([d]) => d === route.query.r) ? route.query.r : "7";
  const { data, error, loading, reload } = useApi(`/api/networks?days=${days}`, 5 * 60 * 1000);
  return (
    <div className="page">
      <div className="page-head">
        <div className="titles">
          <span className="dim small">Network</span>
          <h1>Networks</h1>
          <span className="muted">What each network can reach, its data, who has which address, and VPNs.</span>
        </div>
        <div className="seg" role="group" aria-label="Period">
          {RANGES.map(([id, label]) => <button key={id} className={days === id ? "on" : ""} onClick={() => go("networks", null, { r: id })}>{label}</button>)}
        </div>
      </div>
      {error && <Failed error={error} reload={reload} />}
      {!data && loading && <Loading />}
      {data && (
        <>
          {data.reach?.rows.length > 0 && <Reach r={data.reach} />}
          <Vpn v={data.vpn} />
          {data.networks.map((n) => <Net key={n.id} n={n} total={data.total.bytes} />)}
          {!data.networks.length && <div className="card empty">Nothing yet. NetLens reads your networks once an hour.</div>}
          {data.wifi.length > 0 && (
            <section className="card" aria-label="By Wi-Fi name">
              <h2 style={{ fontSize: 16 }}>By Wi-Fi name</h2>
              <div className="rows">
                {data.wifi.map((w) => (
                  <div key={w.name} className="row wifi-use" style={{ cursor: "default" }}>
                    <span className="stack">
                      <span>{w.name}</span>
                      <span className="dim small">{[w.bands?.length ? `${w.bands.map((b) => BAND[b] || b).join(", ")} GHz` : null, w.network, `${w.online} online now`].filter(Boolean).join(" · ")}</span>
                    </span>
                    {w.bytes > 0 ? <Meter share={w.bytes / data.total.bytes} /> : <span />}
                    <span className="mono small" style={{ textAlign: "right" }}><Bytes n={w.bytes} /><Split down={w.down} up={w.up} /></span>
                  </div>
                ))}
              </div>
              <span className="dim small">A device counts, each day, where it was most of that day. On a day without readings, where it was on the others.</span>
            </section>
          )}
        </>
      )}
    </div>
  );
}
