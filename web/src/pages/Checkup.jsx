import { useState } from "react";
import { ago, useApi } from "../lib.js";
import { Failed, Loading } from "../ui.jsx";
import { Icon } from "../icons.jsx";

// The check-up (UU-C-379): how the network is set up, in plain words. Advice only.
const AREAS = [["wifi", "Wi-Fi"], ["network", "Addresses"], ["gateway", "Gateway"], ["vpn", "VPN"], ["console", "UniFi console and equipment"], ["netlens", "NetLens"]];
const WORD = { bad: "Fix", warn: "Look at", info: "Good to know", ok: "Fine" };
const TONE = { bad: "bad", warn: "warn", info: "muted", ok: "ok" };

export default function Checkup() {
  const { data, error, loading, reload } = useApi("/api/checkup", 10 * 60 * 1000);
  const [all, setAll] = useState(false);
  const items = data?.items || [];
  const n = data?.counts || {};
  const look = (n.bad || 0) + (n.warn || 0);
  return (
    <div className="page">
      <div className="page-head">
        <div className="titles">
          <span className="dim small">Protection</span>
          <h1>Check-up</h1>
          <span className="muted">How your network is set up. NetLens only advises; you change things in UniFi.{data?.at ? ` Read ${ago(data.at)}.` : ""}</span>
        </div>
      </div>
      {error && <Failed error={error} reload={reload} />}
      {!data && loading && <Loading />}
      {data && !items.length && <div className="card empty">NetLens reads your UniFi settings once an hour. The check-up appears after the first read.</div>}
      {items.length > 0 && (
        <>
          <div className="card check-sum">
            <Icon name={look ? "bell" : "check"} size={22} />
            <span className="stack">
              <b>{look ? `${look} point${look === 1 ? "" : "s"} to look at` : "Everything looks right"}</b>
              <span className="dim small">{n.ok || 0} fine · {n.info || 0} good to know</span>
            </span>
            <button className="btn small" style={{ marginLeft: "auto" }} aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Hide what is fine" : "Show what is fine"}</button>
          </div>
          {AREAS.map(([id, label]) => {
            const some = items.filter((i) => i.area === id && (all || i.level !== "ok"));
            return some.length ? (
              <section key={id} className="card" aria-label={label}>
                <h2 style={{ fontSize: 16 }}>{label}</h2>
                <div className="rows">
                  {some.map((i) => (
                    <div key={i.id} className="row check-row" style={{ cursor: "default" }}>
                      <span className={`small ${TONE[i.level]}`}>{WORD[i.level]}</span>
                      <span className="stack">
                        <span>{i.title}</span>
                        {i.text && <span className="dim small">{i.text}</span>}
                        {i.fix && <span className="muted small">{i.fix}</span>}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null;
          })}
        </>
      )}
    </div>
  );
}
