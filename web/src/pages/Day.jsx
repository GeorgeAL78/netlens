import { useState } from "react";
import { bytes, clock, go, href, speed, todayKey, useApi, splitTip, whyBlocked } from "../lib.js";
import { DayStep, Failed, Loading, MARKS, Marks, healthClass, marksTip, Bytes, Meter, Split } from "../ui.jsx";

// Day — every device as a row, the day's hours as columns (UU-C-087). Colour is traffic in
// that hour; ○ roams/connects, ▲ blocked traffic, ✕ failed Wi-Fi joins; hatched = no data. A square
// opens its hour in a panel beside the grid (UU-C-352): traffic, then everything that happened.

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

const kindOf = (e) => (e.kind === "block" || e.kind === "fail" ? e.kind : "roam");
const signOf = (e) => MARKS.find((k) => k.id === kindOf(e));
const times = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const amount = (e) => (e.kind === "block" ? 1 : e.n || 1); // a block counts once however often it was tried, as on Protection
const spot = (ap, channel, band, signal) => [ap, channel ? `ch ${channel}` : null, band, signal != null ? `${signal} dBm` : null].filter(Boolean).join(" · ");

function Moment({ e, from, to }) {
  const k = signOf(e);
  let what;
  let detail;
  let more = null;
  if (e.kind === "block") {
    what = `Blocked: ${e.sites[0] || "a connection"}${e.sites.length > 1 ? ` and ${e.sites.length - 1} more` : ""}${e.n > 1 ? ` ×${e.n}` : ""}`;
    detail = `Stopped by ${whyBlocked(e)}`;
    more = <a className="small" href={href("security", null, { from, to, dev: e.mac, e: e.id })}>Details</a>;
  } else if (e.kind === "fail") {
    what = `${e.label}${e.n > 1 ? ` ×${e.n}` : ""}`;
    detail = e.ap ? `Joining Wi-Fi on ${e.ap}` : "Joining Wi-Fi";
  } else if (e.kind === "roam") {
    what = e.from && e.via && e.from !== e.via ? `Moved: ${e.from} → ${e.via}` : `Changed band or channel on ${e.via || "its access point"}`;
    const a = spot(null, e.fromChannel, e.fromBand, e.fromSignal);
    const b = spot(null, e.channel, e.toBand || e.band, e.signal);
    detail = a && b ? `${a} → ${b}` : b || a;
  } else {
    const place = `${e.via || (e.wired ? "its switch" : "Wi-Fi")}${e.port != null ? ` port ${e.port}` : ""}`;
    what = e.kind === "connect" ? `Connected to ${place}` : `Disconnected from ${place}`;
    detail = e.wired ? "Wired" : spot(e.essid, e.channel, e.band, e.signal);
  }
  return (
    <div className="moment">
      <span className="mono small dim">{clock(e.ts)}</span>
      <span className={k.cls}>{k.sign}</span>
      <span className="stack">
        <span>{what}</span>
        {detail && <span className="dim small">{detail}</span>}
      </span>
      {more}
    </div>
  );
}

// One hour, of one device or of the whole network.
function HourPanel({ q, date, name, at, close, step }) {
  const { from, to, mac } = at;
  const who = mac ? `&mac=${encodeURIComponent(mac)}` : "";
  const report = useApi(at.traffic ? `/api/report?period=custom&date=${date}&from=${from}&to=${to}${who}` : null);
  const hour = useApi(`/api/day/hour?from=${from}&to=${to}${who}`);
  const r = report.data;
  const events = hour.data?.events || [];
  const only = q.k || null;
  const list = only ? events.filter((e) => kindOf(e) === only) : events;
  const sum = (id) => events.filter((e) => kindOf(e) === id).reduce((n, e) => n + amount(e), 0);
  const names = { roam: ["roam or connect", "roams and connects"], block: ["blocked"], fail: ["failed Wi-Fi join"] };
  // The whole network: a line per device, since a busy hour has hundreds of roams.
  const devices = new Map();
  if (!mac) {
    for (const e of list) {
      const d = devices.get(e.mac || e.device) || { mac: e.mac, name: e.device || "unknown device", roam: 0, block: 0, fail: 0 };
      d[kindOf(e)] += amount(e);
      devices.set(e.mac || e.device, d);
    }
  }
  const byDevice = [...devices.values()].sort((a, b) => b.block - a.block || b.fail - a.fail || b.roam - a.roam);
  const tops = (mac ? r?.apps?.map((a) => ({ key: a.appId ?? a.app, name: a.app, n: a.totalBytes, to: href("usage", null, { d: date, from, to, mac, app: a.appId }) })) : r?.clients?.map((c) => ({ key: c.mac, name: c.name, n: c.totalBytes, to: href("day", null, { ...q, h: at.h, mac: c.mac }) }))) || [];
  const topMax = Math.max(1, ...tops.map((t) => t.n));
  return (
    <aside className="panel hour-panel" aria-label={`${name}, ${clock(from)} to ${clock(to)}`}>
      <div className="hour-top">
        <button className="iconbtn" aria-label="Hour before" disabled={!step(-1)} onClick={() => go("day", null, step(-1))}>‹</button>
        <span className="mono small">{clock(from)} – {clock(to)}</span>
        <button className="iconbtn" aria-label="Hour after" disabled={!step(1)} onClick={() => go("day", null, step(1))}>›</button>
        <a className="iconbtn end" href={close} aria-label="Close">×</a>
      </div>
      <h2>{name}</h2>

      <h3>Traffic</h3>
      {!at.traffic && <p className="dim small">Not known hour by hour for this time.</p>}
      {report.error && <Failed error={report.error} reload={report.reload} />}
      {at.traffic && !r && report.loading && <Loading />}
      {r && (
        <>
          <span className="hour-total"><Bytes n={r.totals.bytes} /> <span className="dim small">↓ <Bytes n={r.totals.rx} /> · ↑ <Bytes n={r.totals.tx} /></span></span>
          {tops.slice(0, 5).map((t) => (
            <a key={t.key} className="hour-app" href={t.to}>
              <span className="ellipsis">{t.name}</span>
              <Meter share={t.n / topMax} />
              <span className="mono small"><Bytes n={t.n} /></span>
            </a>
          ))}
          {r.totals.bytes > 0 && <a className="small" href={href("usage", null, { d: date, from, to, mac })}>{tops.length > 5 ? `All ${tops.length} ${mac ? "apps" : "devices"}, in 5-minute steps` : "In 5-minute steps"}</a>}
        </>
      )}

      <h3>What happened</h3>
      {hour.error && <Failed error={hour.error} reload={hour.reload} />}
      {!hour.data && hour.loading && <Loading />}
      {hour.data && (
        <>
          {events.length > 0 && (
            <div className="chips">
              {MARKS.filter((k) => sum(k.id)).map((k) => (
                <button key={k.id} className={`btn small ${only === k.id ? "on" : ""}`} aria-pressed={only === k.id} onClick={() => go("day", null, { ...q, k: only === k.id ? null : k.id })}>
                  <span className={k.cls}>{k.sign}</span> {k.id === "block" ? `${sum("block").toLocaleString()} blocked` : times(sum(k.id), ...names[k.id])}
                </button>
              ))}
            </div>
          )}
          {!events.length && <p className="dim small">{at.traffic ? "No roams, blocks or failed joins." : "Nothing logged for this hour."}</p>}
          {events.length > 0 && !list.length && <p className="dim small">Nothing of this kind in this hour. <a href={href("day", null, { ...q, k: null })}>Show everything</a></p>}
          {list.length > 0 && <div>{mac
            ? list.map((e, i) => <Moment key={`${e.ts}-${i}`} e={e} from={from} to={to} />)
            : byDevice.map((d) => (
                <a key={d.mac || d.name} className="hour-dev" href={d.mac ? href("day", null, { ...q, h: at.h, mac: d.mac }) : href("security", null, { from, to })}>
                  <span className="ellipsis">{d.name}</span>
                  <span className="small">{MARKS.filter((k) => d[k.id]).map((k) => <span key={k.id} className={k.cls || "muted"}>{k.sign} {d[k.id]}</span>)}</span>
                </a>
              ))}</div>}
        </>
      )}
      {mac && <a className="btn small" style={{ alignSelf: "flex-start" }} href={href("device", mac, { d: date })}>Open {name}</a>}
    </aside>
  );
}

export default function Day({ route }) {
  const date = route.query.d || todayKey();
  const [show, setShow] = useState("all");
  const { data, error, loading, reload } = useApi(`/api/day?date=${date}`, date === todayKey() ? 5 * 60 * 1000 : 0);
  const q = route.query;
  const only = MARKS.some((k) => k.id === q.k) ? q.k : null; // one kind of mark, picked in the legend
  const kind = MARKS.find((k) => k.id === only);
  const linked = (data?.rows || []).filter((r) => (show === "all" ? true : show === "wired" ? r.link?.wired : r.link && !r.link.wired));
  const rows = kind ? linked.filter((r) => r.marks?.some((m) => kind.has(m))) : linked;
  const counts = Object.fromEntries(MARKS.map((k) => [k.id, linked.reduce((n, r) => n + (r.marks || []).reduce((a, m) => a + k.has(m), 0), 0) + (show === "all" ? (data?.outside || []).reduce((a, m) => a + k.has(m), 0) : 0)]));
  const allMarks = data?.hours.map((_, h) => (data.rows || []).reduce((s, r) => { for (const k of ["roam", "conn", "block", "fail"]) s[k] += r.marks?.[h]?.[k] || 0; return s; }, { roam: 0, conn: 0, fail: 0, block: 0, ...data.outside?.[h] }));
  const max = Math.max(1, ...(data?.rows || []).flatMap((r) => r.hourly));
  const netMax = Math.max(1, ...(data?.network.hourly || [0]));
  const top = data?.rows?.[0];
  const cellState = (h) => (data.detail[h] == null ? "later" : data.detail[h] ? "" : "nodata");
  // The open square, from the address: ?h=3&mac=… (no mac = the whole network).
  const h0 = q.h != null && q.h !== "" ? Number(q.h) : null;
  const openRow = q.mac ? data?.rows.find((r) => r.mac === q.mac) : null;
  const canOpen = (h, row) => h >= 0 && h < 24 && data.detail[h] != null && (Boolean(data.detail[h]) || Boolean(marksTip(row ? row.marks?.[h] : allMarks[h])));
  const open = data && Number.isInteger(h0) && data.hours[h0] && data.detail[h0] != null && (!q.mac || openRow);
  const pick = (h, mac = null) => go("day", null, { ...q, h, mac });
  const isOpen = (h, mac = null) => open && h0 === h && (q.mac || null) === mac;
  const step = (by) => {
    for (let h = h0 + by; h >= 0 && h < 24; h += by) if (canOpen(h, openRow)) return { ...q, h };
    return null;
  };
  return (
    <div className="split">
    <div className="main">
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
              {MARKS.map((k) => (
                <button key={k.id} className={`btn small ${only === k.id ? "on" : ""}`} aria-pressed={only === k.id} disabled={!counts[k.id] && only !== k.id} title={only === k.id ? "Show every device again" : "Show only the devices and hours with these"} onClick={() => go("day", null, { ...q, k: only === k.id ? null : k.id })}>
                  <span className={k.cls}>{k.sign}</span> {k.label} <span className="dim">{counts[k.id].toLocaleString()}</span>
                </button>
              ))}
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
            <div className={`heat day-heat ${open ? "beside" : ""}`}>
              <span />
              {data.hours.map((t, h) => (
                <button
                  key={t}
                  className="hdr"
                  title={`Open ${String(h).padStart(2, "0")}:00 for the whole network`}
                  onClick={() => canOpen(h, null) && pick(h)}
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
                  className={`cell ${cellState(h)} ${isOpen(h) ? "open" : ""}`}
                  style={cellState(h) ? undefined : { background: shade(v, netMax) }}
                  title={`${String(h).padStart(2, "0")}:00 · ${bytes(v)}${splitTip(data.network.hourlyDown?.[h], data.network.hourlyUp?.[h])}${marksTip(allMarks[h])}${data.outside?.[h]?.block ? ` (${data.outside[h].block} not tied to a device)` : ""}`}
                  onClick={() => canOpen(h, null) && pick(h)}
                >
                  {/* Only what no device below can show: blocks not tied to one (UU-C-358). */}
                  {cellState(h) === "later" ? null : <Marks m={data.outside?.[h]} only={only} />}
                </button>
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
                      className={`cell ${st} ${isOpen(h, r.mac) ? "open" : ""} ${kind && !kind.has(m) ? "faded" : ""} ${st === "nodata" && marksTip(m) ? "has" : ""}`}
                      style={st ? undefined : { background: shade(v, max) }}
                      title={`${r.name} · ${String(h).padStart(2, "0")}:00 · ${st === "nodata" ? "traffic not known by hour" : bytes(v)}${splitTip(r.hourlyDown?.[h], r.hourlyUp?.[h])}${marksTip(m)}`}
                      onClick={() => canOpen(h, r) && pick(h, r.mac)}
                    >
                      {st === "later" ? null : <Marks m={m} only={only} />}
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
    </div>
    {open && (
      <HourPanel
        key={`${date}|${h0}|${q.mac || ""}`}
        q={q}
        date={date}
        name={openRow ? openRow.name : "Whole network"}
        at={{ h: h0, from: data.hours[h0], to: data.hours[h0] + HOUR, mac: q.mac || null, traffic: Boolean(data.detail[h0]) }}
        close={href("day", null, { ...q, h: null, mac: null })}
        step={step}
      />
    )}
    </div>
  );
}
