import { useState } from "react";
import { bytes, clock, go, href, speed, todayKey, useApi, splitTip } from "../lib.js";
import { DayStep, Failed, Loading, healthClass, Bytes, Split } from "../ui.jsx";

// Day — every device as a row, the day's hours as columns (UU-C-087). Colour is traffic in
// that hour; ○ roams/connects, ▲ blocked traffic, ✕ failed Wi-Fi joins; hatched = no data.

const HOUR = 3600000;

function linkText(link, start) {
  if (!link) return "not seen";
  if (link.unsampled && !link.via) return `${link.wired ? "Wired" : "Wi-Fi"} · no connection details that day`;
  // From the System Log (UU-C-102): when UniFi logged it, as a time that day or an earlier date.
  const when = link.logged
    ? ` (logged ${link.logged >= start ? new Date(link.logged).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : new Date(link.logged).toLocaleDateString([], { month: "short", day: "numeric" })})`
    : "";
  if (link.wired) return `Wired · ${link.via || "switch"}${link.port != null ? ` port ${link.port}` : ""}${link.speed ? ` · ${speed(link.speed)}` : ""}${when}`;
  const aps = link.aps?.length > 1 ? link.aps.join(" → ") : link.via; // every AP it used that day
  return `Wi-Fi · ${aps || "AP"}${link.band ? ` · ${link.band}` : ""}${link.signal != null ? ` · ${link.signal} dBm` : ""}${when}`;
}

function shade(v, max) {
  if (!(v > 0)) return "var(--cell-0)";
  const s = Math.sqrt(v / max); // square root, so one huge device does not wash out the rest
  return s < 0.12 ? "var(--cell-1)" : s < 0.3 ? "var(--cell-2)" : s < 0.5 ? "var(--cell-3)" : s < 0.8 ? "var(--cell-4)" : "var(--cell-5)";
}

function mark(m) {
  if (!m) return "";
  if (m.block) return "▲";
  if (m.fail) return "✕";
  if (m.roam || m.conn) return "○";
  return "";
}

export default function Day({ route }) {
  const date = route.query.d || todayKey();
  const [show, setShow] = useState("all");
  const { data, error, loading, reload } = useApi(`/api/day?date=${date}`, date === todayKey() ? 5 * 60 * 1000 : 0);
  const rows = (data?.rows || []).filter((r) => (show === "all" ? true : show === "wired" ? r.link?.wired : r.link && !r.link.wired));
  const max = Math.max(1, ...(data?.rows || []).flatMap((r) => r.hourly));
  const netMax = Math.max(1, ...(data?.network.hourly || [0]));
  const cols = "minmax(180px, 250px) repeat(24, minmax(0, 1fr)) 124px";
  const top = data?.rows?.[0];
  const cellState = (h) => (data.detail[h] == null ? "later" : data.detail[h] ? "" : "nodata");
  return (
    <div className="page">
      <div className="page-head">
        <div className="titles">
          <span className="dim small">Activity · Timeline</span>
          {data && (
            <p className="lede">
              <Bytes n={data.network.total} />
              <span className="soft">{data.today ? " so far" : ""}{data.network.down || data.network.up ? " · " : ""}</span>
              {data.network.down || data.network.up ? <span className="soft">↓ <Bytes n={data.network.down} /> ↑ <Bytes n={data.network.up} /></span> : null}
              {top && top.total > 0 && (
                <>
                  <span className="soft"> — busiest </span>
                  <a href={href("device", top.mac, { d: date })}>{top.name}</a>
                  <span className="soft"> with <Bytes n={top.total} />.</span>
                </>
              )}
            </p>
          )}
        </div>
        <DayStep date={date} onDate={(d) => go("day", null, { d: d === todayKey() ? null : d })} />
      </div>
      {error && <Failed error={error} reload={reload} />}
      {!data && loading && <Loading />}
      {data && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center" }}>
            <div className="seg" role="group" aria-label="Show">
              {[
                ["all", `All · ${data.rows.length}`],
                ["wifi", "Wi-Fi"],
                ["wired", "Wired"],
              ].map(([id, label]) => (
                <button key={id} className={show === id ? "on" : ""} onClick={() => setShow(id)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="legend" style={{ marginLeft: "auto" }}>
              <span><i style={{ background: "var(--cell-4)" }} />traffic</span>
              <span>○ roam / connect</span>
              <span><span className="bad">▲</span> blocked</span>
              <span><span className="bad">✕</span> failed Wi-Fi join</span>
              <span><i style={{ background: "var(--stripe-nodata)" }} />no data</span>
            </div>
          </div>
          {data.lostSpans?.some((s) => s.lumpBytes != null) && (
            <p className="note warn">
              This day is counted in full, but its later hours are known only together:{" "}
              {data.lostSpans.filter((s) => s.lumpBytes != null).map((s, i) => `${i ? ", " : ""}${bytes(s.lumpBytes)} from ${clock(s.from)} to ${s.to >= data.end ? "midnight" : clock(s.to)}`)}. NetLens
              misread them after UniFi's update to Network 11, and UniFi no longer has them hour by hour.
            </p>
          )}
          {data.lostSpans?.some((s) => s.lumpBytes == null) && (
            <p className="note warn">
              Part of this day was never saved: UniFi had already deleted the detail before NetLens could read it. Those hours
              are hatched, not empty.
            </p>
          )}
          <div className="card scroll-x" style={{ padding: "14px 16px" }}>
            <div className="heat" style={{ gridTemplateColumns: cols, minWidth: 980 }}>
              <span />
              {data.hours.map((t, h) => (
                <button
                  key={t}
                  className="hdr"
                  title={`Open ${String(h).padStart(2, "0")}:00 for the whole network`}
                  onClick={() => go("usage", null, { d: date, from: t, to: t + HOUR })}
                >
                  {h % 3 === 0 ? String(h).padStart(2, "0") : "·"}
                </button>
              ))}
              <span className="tot dim small">total</span>

              <a className="who" href={href("usage", null, { d: date })}>
                <span className="status-dot" />
                <span className="stack">
                  <strong className="nm">Whole network</strong>
                  <span className="dim small">{data.rows.length} devices</span>
                </span>
              </a>
              {data.network.hourly.map((v, h) => (
                <button
                  key={h}
                  className={`cell ${cellState(h)}`}
                  style={cellState(h) ? undefined : { background: shade(v, netMax) }}
                  title={`${String(h).padStart(2, "0")}:00 · ${bytes(v)}${splitTip(data.network.hourlyDown?.[h], data.network.hourlyUp?.[h])}`}
                  onClick={() => !cellState(h) && go("usage", null, { d: date, from: data.hours[h], to: data.hours[h] + HOUR })}
                />
              ))}
              <span className="tot"><Bytes n={data.network.total} /><Split down={data.network.down} up={data.network.up} /></span>

              {rows.map((r) => [
                <a key={`${r.mac}-n`} className="who" href={href("device", r.mac, { d: date })} style={{ borderTop: "1px solid var(--line-soft)", paddingTop: 6 }}>
                  <span className={`status-dot ${healthClass(r.health)}`} />
                  <span className="stack">
                    <span className="nm ellipsis">{r.name}</span>
                    <span className="dim small ellipsis">{linkText(r.link, data.hours[0])}</span>
                  </span>
                </a>,
                ...r.hourly.map((v, h) => {
                  const st = cellState(h);
                  const m = r.marks?.[h];
                  return (
                    <button
                      key={`${r.mac}-${h}`}
                      className={`cell ${st}`}
                      style={st ? undefined : { background: shade(v, max), color: m?.block || m?.fail ? "var(--bad)" : undefined }}
                      title={`${r.name} · ${String(h).padStart(2, "0")}:00 · ${bytes(v)}${splitTip(r.hourlyDown?.[h], r.hourlyUp?.[h])}${m?.roam ? ` · ${m.roam} roam(s)` : ""}${m?.conn ? ` · ${m.conn} connect(s)` : ""}${m?.block ? ` · ${m.block} blocked` : ""}${m?.fail ? ` · ${m.fail} failed Wi-Fi join(s)` : ""}`}
                      onClick={() => !st && go("usage", null, { d: date, from: data.hours[h], to: data.hours[h] + HOUR, mac: r.mac })}
                    >
                      {st ? "" : mark(m)}
                    </button>
                  );
                }),
                <span key={`${r.mac}-t`} className="tot"><Bytes n={r.total} /><Split down={r.down} up={r.up} /></span>,
              ])}
            </div>
            {!rows.length && <div className="empty">No devices for this filter on this day.</div>}
          </div>
        </>
      )}
    </div>
  );
}
