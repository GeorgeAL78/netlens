import { useEffect, useState } from "react";
import { deviceGroups, useApi } from "../lib.js";
import { Finder } from "../ui.jsx";

// A message when a chosen device comes or goes (UU-C-394). `put(body)` saves and refreshes.
const AFTER = [[15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"]];

export default function Watch({ list, put, ready, start }) {
  const devices = useApi("/api/devices");
  const [open, setOpen] = useState(false);
  // From a device's own page: it is added at once, and only once.
  const [asked, setAsked] = useState(null);
  useEffect(() => {
    if (!start || asked === start) return;
    setAsked(start);
    if (!list.some((w) => w.mac === start)) put({ watch: { mac: start } });
  }, [start]); // eslint-disable-line react-hooks/exhaustive-deps
  const have = new Set(list.map((w) => w.mac));
  const groups = deviceGroups((devices.data?.devices || []).filter((d) => !have.has(d.mac)), (d) => {
    setOpen(false);
    put({ watch: { mac: d.mac } });
  });
  return (
    <section className="card" aria-label="When a device comes or goes">
      <div className="card-head">
        <h2 style={{ fontSize: 16 }}>When a device comes or goes</h2>
        <button className="btn small end" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Cancel" : "Add a device"}</button>
      </div>
      {!ready && list.length > 0 && <span className="warn small">Nothing is sent until one of the ways above is on.</span>}
      {open && <Finder className="finder" browse placeholder="Pick a device" groups={groups} />}
      {!list.length && !open && <span className="muted small">Pick a phone, a tablet or a car, and NetLens tells you when it joins your network or leaves it.</span>}
      {list.length > 0 && (
        <div className="rows">
          {list.map((w) => (
            <div key={w.mac} className="row watch-row" style={{ cursor: "default" }}>
              <span className="stack">
                <span>{w.name}</span>
                <span className="dim small">{w.here == null ? "Not checked yet" : w.here ? "On the network now" : "Away now"} · would have sent {w.recent} message{w.recent === 1 ? "" : "s"} in the last 14 days</span>
              </span>
              <span className="chips" style={{ alignItems: "center" }}>
                <label className="tick"><input type="checkbox" checked={w.came} onChange={(e) => put({ watch: { mac: w.mac, came: e.target.checked } })} />Comes</label>
                <label className="tick"><input type="checkbox" checked={w.left} onChange={(e) => put({ watch: { mac: w.mac, left: e.target.checked } })} />Leaves</label>
                <select className="field" aria-label={`${w.name} counts as gone after`} value={w.after} onChange={(e) => put({ watch: { mac: w.mac, after: Number(e.target.value) } })}>
                  {AFTER.map(([n, label]) => <option key={n} value={n}>gone after {label}</option>)}
                </select>
                <button className="btn small" onClick={() => put({ watch: { mac: w.mac, remove: true } })}>Remove</button>
              </span>
            </div>
          ))}
        </div>
      )}
      {list.length > 0 && <span className="dim small">A phone asleep can drop off the network for an hour. If it sends too much, choose a longer time.</span>}
    </section>
  );
}
