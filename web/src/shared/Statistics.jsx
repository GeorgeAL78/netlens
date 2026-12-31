import { useState } from "react";
import { shortDate, useApi } from "../lib.js";
import { Failed, Loading } from "../ui.jsx";

// Every statistic UniFi offers, by its own list (UU-C-395): used by NetLens or not, and what the
// last UniFi update changed.
const WORDS = {
  activityBySiteByClient: "Each device: time online, data, signal, retries",
  applicationTrafficBySite: "Apps, whole network",
  applicationTrafficBySiteByClient: "Apps, per device",
  bridgeBySiteByDevice: "Wireless links between access points",
  clientCountBySite: "Number of devices, whole network",
  clientCountBySiteByDevice: "Number of devices, per access point or switch",
  countryTrafficBySite: "Data per country",
  lteBySiteByDevice: "LTE modem signal",
  mbbBySiteByDevice: "Mobile broadband signal",
  metricsBySiteByWanByIsp: "Provider quality, for satellite lines",
  outletBySiteByDevice: "Power per outlet of a UniFi power strip",
  portBySiteByDevice: "Switch ports: data, errors, drops, PoE power",
  portTrafficBySiteByDevice: "Data per switch",
  roamBySiteByClient: "Roams, per device",
  roamBySiteByDevice: "Roams, per access point",
  systemBySiteByDevice: "UniFi equipment: processor, memory, temperature, fan",
  trafficFlowBySiteBase: "Connections allowed and blocked: risk, country, rule",
  trafficFlowBySiteExtended: "Connections allowed and blocked, per device",
  vpnActivityBySiteByClient: "Data per VPN user",
  wanBySite: "The internet line: data, peaks, latency, availability",
  wanBySiteByDevice: "The internet line, per gateway",
  wanTrafficBySiteByClient: "Internet data, per device",
  wiredDurationBySiteByClient: "Time on a cable, per device",
  wirelessAnalyticsBySiteByDevice: "Wi-Fi quality per Wi-Fi name and radio",
  wirelessBySite: "Wi-Fi, whole network: signal, load, interference",
  wirelessBySiteByDevice: "Wi-Fi per access point: signal, load, interference",
  wirelessClientCountBySite: "Devices on Wi-Fi, per Wi-Fi name",
  wirelessConnectivityAnalyticsBySiteByDevice: "Failed Wi-Fi joins and why, per access point",
  wirelessConnectivityBySite: "Wi-Fi joins, whole network",
  wirelessTrafficBySiteByDevice: "Wi-Fi data, per access point",
};

export default function Statistics() {
  const { data, error, loading, reload } = useApi("/api/unifi/statistics", 0);
  const [all, setAll] = useState(false);
  if (error) return <Failed error={error} reload={reload} />;
  if (!data) return loading ? <Loading /> : null;
  if (!data.list.length) return <p className="setup-dim">{data.at ? "This UniFi version has no such list. Network 11 and later do." : "NetLens has not read the list yet. It does so with the next update."}</p>;
  const c = data.change;
  const list = [...data.list].sort((a, b) => Boolean(b.used) - Boolean(a.used));
  const shown = all ? list : list.slice(0, 12);
  const name = (k) => {
    const [s, ...value] = k.split(".");
    return value.length ? `${value.join(".")} (${WORDS[s] || s})` : WORDS[s] || s;
  };
  return (
    <div className="stack" style={{ gap: 12 }}>
      <p className="setup-dim">The {list.length} statistics UniFi Network {data.version} can give. NetLens reads {list.filter((s) => s.used).length} of them; it gets the rest of its figures elsewhere in UniFi, in finer detail.</p>
      {c ? (
        <div className="card">
          <b className="small">Changed from {c.from} to {c.to}, {shortDate(c.at)}</b>
          {c.added.length > 0 && <span className="small">New: {c.added.map(name).join(", ")}</span>}
          {c.gone.length > 0 && <span className="small warn">Gone: {c.gone.map(name).join(", ")}</span>}
        </div>
      ) : (
        <span className="dim small">No change seen since {shortDate(data.at)}.</span>
      )}
      <div className="rows">
        {shown.map((s) => (
          <details key={s.name} className="row" style={{ display: "block" }}>
            <summary><span>{name(s.name)}</span> {s.used && <span className="ok small"> · used for {s.used}</span>}</summary>
            <span className="dim small mono" style={{ overflowWrap: "anywhere" }}>{s.name}: {s.values.join(", ") || "no figures of its own"}</span>
          </details>
        ))}
      </div>
      {list.length > 12 && <button className="btn small" style={{ alignSelf: "flex-start" }} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${list.length}`}</button>}
    </div>
  );
}
