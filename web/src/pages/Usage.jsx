import { whyBlocked, bytes, clock, dayLabel, duration, go, href, isPlumbing, todayKey, useApi, sessionDetail, splitTip } from "../lib.js";
import { Bars, DayStep, Failed, Finder, Loading, Meter, Bytes, Split } from "../ui.jsx";

// Usage (UU-C-087): apps, categories, devices and sessions for a day, an hour or a range.
// Every figure on the page comes from one basis and adds up — header = apps = categories =
// devices = chart (+ what UniFi kept no time detail for). Filters are chips; click to drill.

const HOUR = 3600000;
const RANGES = [
  ["day", "Today"],
  ["7d", "7 days"],
  ["30d", "30 days"],
  ["90d", "90 days"],
];

// What the hour's marks on the Timeline stand for (UU-C-352): connections blocked and Wi-Fi joins
// that failed. Traffic alone says nothing about either.
const listed = (names, max = 3) => names.slice(0, max).join(", ") + (names.length > max ? ` and ${names.length - max} more` : "");
function HourNotes({ from, to, mac, date }) {
  const blocks = useApi(`/api/threats?from=${from}&to=${to}`);
  const joins = useApi(`/api/wifi-joins?from=${from}&to=${to}${mac ? `&mac=${encodeURIComponent(mac)}` : ""}`);
  const list = (blocks.data?.incidents || []).filter((x) => !mac || x.mac === mac);
  const n = list.reduce((a, x) => a + x.n, 0);
  const uniq = (xs) => [...new Set(xs)];
  const failed = (joins.data?.devices || []).filter((d) => d.fails);
  const fails = failed.reduce((a, d) => a + d.fails, 0);
  const attempts = joins.data?.failures || [];
  return (
    <>
      {n > 0 && (
        <p className="note">
          <span className="bad">▲</span> {n} connection{n === 1 ? "" : "s"} blocked in this hour{mac ? "" : ` (${listed(uniq(list.map((x) => x.device)))})`}: {listed(uniq(list.flatMap((x) => x.sites.map((s) => s.name))))}, stopped by {listed(uniq(list.map((x) => whyBlocked({ intrusion: x.kind === "intrusion", category: x.event?.detail?.category, rule: x.rule }))), 2)}.{" "}
          <a href={href("security", null, { from, to, dev: mac, e: list.length === 1 ? list[0].id : null })}>{list.length === 1 ? "Details" : `See all ${list.length}`}</a>
        </p>
      )}
      {fails > 0 && (
        <p className="note">
          <span className="bad">✕</span> {fails} failed Wi-Fi join{fails === 1 ? "" : "s"} in this hour:{" "}
          {mac
            ? listed(attempts.map((f) => `${clock(f.ts)} ${f.label.toLowerCase()}${f.ap ? ` (${f.ap})` : ""}${f.n > 1 ? ` ×${f.n}` : ""}`), 4)
            : failed.slice(0, 5).map((d, i) => (
                <span key={d.mac}>{i ? ", " : ""}<a href={href("device", d.mac, { d: date, tab: "connection" })}>{d.name}</a> ×{d.fails}</span>
              ))}
          {!mac && failed.length > 5 ? ` and ${failed.length - 5} more` : ""}.{" "}
          {mac && <a href={href("device", mac, { d: date, tab: "connection" })}>Its Wi-Fi connection</a>}
        </p>
      )}
    </>
  );
}

export default function Usage({ route }) {
  const q = route.query;
  const range = q.r || "day";
  const date = q.d || todayKey();
  const isToday = date === todayKey();
  const params = new URLSearchParams();
  if (range === "day") {
    if (isToday && !q.from) params.set("period", "today");
    else {
      params.set("period", "custom");
      params.set("date", date);
    }
    if (q.from && q.to) {
      params.set("from", q.from);
      params.set("to", q.to);
    }
  } else params.set("period", range);
  if (q.mac) params.set("mac", q.mac);
  if (q.app) params.set("appId", q.app);
  if (q.cat) params.set("category", q.cat);
  const { data: r, error, loading, reload } = useApi(`/api/report?${params}`);
  const set = (patch) => go("usage", null, { ...q, ...patch });

  const device = q.mac ? r?.clients?.find((c) => c.mac === q.mac)?.name || q.mac : null;
  const appLabel = q.app ? (r?.apps?.find((a) => String(a.appId) === String(q.app))?.app || String(q.app).replace(/^svc:/, "")) : null;
  const catLabel = q.cat ? r?.categories?.find((c) => String(c.catId) === String(q.cat))?.category || "category" : null;
  const scope = q.from ? `${clock(Number(q.from))} – ${clock(Number(q.to))}` : range === "day" ? dayLabel(date) : `last ${range.replace("d", " days")}`;

  const chart = (r?.timeline || []).map((b) => ({
    value: b.totalBytes,
    nodata: b.lost >= 0.99,
    tip: `${b.label} · ${bytes(b.totalBytes)}${splitTip(b.down, b.up)}${b.fillBytes ? ` (+${bytes(b.fillBytes)} daily total only)` : ""}`,
    onClick:
      r.grain === "day"
        ? () => go("usage", null, { ...q, r: null, d: b.label, from: null, to: null })
        : r.grain === "hour" && b.totalBytes > 0
          ? () => set({ from: b.t, to: b.t + HOUR })
          : undefined,
  }));
  // Finder groups and the top-apps row (UU-C-112). Plumbing (protocols, CDNs, unclassified)
  // stays pickable, last, under its own heading.
  const choices = r?.appChoices || [];
  const appItem = (a) => ({
    key: `a${a.value}`,
    label: a.app,
    sub: bytes(a.totalBytes),
    on: String(q.app) === String(a.value),
    pick: () => set({ app: a.value, cat: null }),
  });
  // UniFi's own app names only: a connection-record name (steamcontent.com) is often the same
  // traffic as an app already listed.
  const topApps = choices.filter((a) => a.source === "unifi" && !isPlumbing(a)).slice(0, 6);
  const finderGroups = [
    { label: "Apps", items: choices.filter((a) => a.source === "unifi" && !isPlumbing(a)).map(appItem) },
    { label: "Found in connection records", items: choices.filter((a) => a.source === "detected" && !isPlumbing(a)).map(appItem) },
    { label: "On your network", items: choices.filter((a) => a.source === "local").map(appItem) },
    {
      label: "Categories",
      items: (r?.categories || [])
        .filter((c) => c.catId != null)
        .map((c) => ({ key: `c${c.catId}`, label: c.category, sub: bytes(c.totalBytes), on: String(q.cat) === String(c.catId), pick: () => set({ cat: c.catId, app: null }) })),
    },
    {
      label: "Devices",
      items: (r?.clients || []).map((c) => ({ key: `d${c.mac}`, label: c.name || c.mac, sub: bytes(c.totalBytes), on: q.mac === c.mac, pick: () => set({ mac: c.mac }) })),
    },
    { label: "Protocols and background", items: choices.filter((a) => a.source !== "local" && isPlumbing(a)).map(appItem) },
  ];
  // A real app rather than SSL/TLS — but only when it is a real part of the traffic; otherwise the
  // honest top entry (UU-C-172: a device with 236 GB of SSL/TLS showed "GitHub 1.3 GB").
  const realApp = (r?.apps || []).find((a) => !isPlumbing(a));
  const busiest = realApp && realApp.totalBytes >= 0.1 * (r?.totals?.bytes || 0) ? realApp : r?.apps?.[0];
  // "mostly real-debrid.com" only where it is not a guess (UU-C-178): connection records do not say
  // which encrypted row (SSL/TLS, QUIC, Unidentified) a flow belongs to, so the line goes on the
  // one encrypted row that is at least half of everything in view, and only if one destination
  // carried at least half of the recorded traffic.
  const firstPlumbing = (r?.apps || []).find((a) => isPlumbing(a));
  const explainRow =
    // The destination must also fit the row's size (UU-C-192).
    firstPlumbing && firstPlumbing.totalBytes >= 0.5 * (r?.totals?.bytes || 0) && r?.topDestinations?.[0]?.share >= 0.5 && r.topDestinations[0].bytes >= 0.5 * firstPlumbing.totalBytes && r.topDestinations[0].bytes <= 1.25 * firstPlumbing.totalBytes ? firstPlumbing : null;
  const appsMax = Math.max(1, ...(r?.apps || []).map((a) => a.totalBytes));
  const catTotal = Math.max(1, (r?.categories || []).reduce((n, c) => n + c.totalBytes, 0));

  return (
    <div className="page">
      <div className="crumbs">
        <span>Activity</span>
        <span>/</span>
        <a href={href("usage", null, range === "day" ? { d: q.d } : { r: range })}>Apps</a>
        {q.from && (
          <>
            <span>/</span>
            <span>{scope}</span>
          </>
        )}
      </div>
      <div className="page-head">
        <div className="titles">
          <h1>{appLabel || device || "Apps"}{q.from ? ` · ${scope}` : ""}</h1>
          <span className="muted">
            {[device && appLabel ? device : null, range === "day" ? dayLabel(date) : `last ${range.replace("d", " days")}`].filter(Boolean).join(" · ")}
            {q.from ? " · every figure covers only this hour" : ""}
          </span>
        </div>
        <div className="seg" role="group" aria-label="Range">
          {RANGES.map(([id, label]) => (
            <button key={id} className={range === id && (id !== "day" || isToday) ? "on" : ""} onClick={() => go("usage", null, { ...q, r: id === "day" ? null : id, d: null, from: null, to: null })}>
              {label}
            </button>
          ))}
        </div>
        {/* One box for apps, categories and devices (UU-C-112); replaces the app dropdown. */}
        {r && <Finder className="finder" browse placeholder="Filter by app, category or device" groups={finderGroups} />}
        {range === "day" && <DayStep date={date} onDate={(d) => set({ d: d === todayKey() ? null : d, from: null, to: null })} />}
      </div>

      {topApps.length > 0 && (
        <div className="quick" role="group" aria-label="Top apps">
          <span className="dim small">Top apps</span>
          {topApps.map((a) => (
            <button key={a.value} className={`btn small ${String(q.app) === String(a.value) ? "on" : ""}`} onClick={() => set({ app: String(q.app) === String(a.value) ? null : a.value, cat: null })}>
              {a.app.replace(/ \(.*\)$/, "")} <span className="dim"><Bytes n={a.totalBytes} /></span> {Number(a.down) || Number(a.up) ? <span className="dim small">↓ <Bytes n={a.down} /> ↑ <Bytes n={a.up} /></span> : null}
            </button>
          ))}
        </div>
      )}

      {(q.from || q.mac || q.app || q.cat) && (
        <div className="chips">
          {q.from && <span className="chip">{scope}<button aria-label="Remove hour filter" onClick={() => set({ from: null, to: null })}>×</button></span>}
          {q.mac && <span className="chip">Device: {device}<button aria-label="Remove device filter" onClick={() => set({ mac: null })}>×</button></span>}
          {q.app && <span className="chip">App: {appLabel}<button aria-label="Remove app filter" onClick={() => set({ app: null })}>×</button></span>}
          {q.cat && <span className="chip">Category: {catLabel}<button aria-label="Remove category filter" onClick={() => set({ cat: null })}>×</button></span>}
          {q.mac && <a className="btn small" href={href("device", q.mac, { d: q.d })}>Open device</a>}
          {(q.mac || q.app || q.cat) && (
            <a className="btn small" href={href("alerts", null, { mac: q.mac, macLabel: device, app: q.app, appLabel: appLabel, cat: q.cat, catLabel: catLabel })}>
              Set a limit…
            </a>
          )}
        </div>
      )}

      {q.from && q.to && !q.app && !q.cat && <HourNotes key={`${q.from}|${q.to}|${q.mac || ""}`} from={q.from} to={q.to} mac={q.mac || null} date={date} />}
      {error && <Failed error={error} reload={reload} />}
      {!r && loading && <Loading />}
      {r && (
        <>
          <div className="grid g4">
            <div className="card tight stat">
              <span className="label">Total</span>
              <span className="value"><Bytes n={r.totals.bytes} /></span>
              <span className="sub">↓ <Bytes n={r.totals.rx} /> · ↑ <Bytes n={r.totals.tx} /></span>
            </div>
            {/* Filtered to a device or an app: how long it was in use (UU-C-108). The busiest
                device / app cards drop out when the filter already names it. */}
            {(q.mac || q.app) && r.time && (
              <div className="card tight stat">
                <span className="label">Time in use</span>
                <span className="value">{r.time.inUseMs ? duration(r.time.inUseMs / 1000) : "—"}</span>
                <span className="sub">{r.time.sessions} session{r.time.sessions === 1 ? "" : "s"}, overlaps counted once</span>
              </div>
            )}
            {!q.mac && (
              <div className="card tight stat">
                <span className="label">Busiest device</span>
                <span className="value small ellipsis">{r.clients[0]?.name || "—"}</span>
                <span className="sub"><Bytes n={r.clients[0]?.totalBytes} /> · <Split down={r.clients[0]?.bytesRx} up={r.clients[0]?.bytesTx} /></span>
              </div>
            )}
            {!q.app && (
              <div className="card tight stat">
                <span className="label">Busiest app</span>
                <span className="value small ellipsis">{busiest?.app || "—"}</span>
                <span className="sub">{busiest ? <><Bytes n={busiest.totalBytes} /> · <Split down={busiest.bytesRx} up={busiest.bytesTx} /> · {busiest.category}</> : ""}</span>
              </div>
            )}
            <div className="card tight stat">
              <span className="label">Inside your network</span>
              <span className="value"><Bytes n={r.localBytes} /></span>
              <span className="sub"><Split down={r.localDown} up={r.localUp} />{Number(r.localDown) || Number(r.localUp) ? " · " : ""}not counted by UniFi</span>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>{r.grain === "5min" ? "In 5-minute steps" : r.grain === "hour" ? "By hour" : "By day"}</h2>
              <span className="hint">{r.grain === "hour" ? "click an hour to zoom in" : r.grain === "day" ? "click a day to open it" : ""}</span>
              {q.from && <button className="btn small end" onClick={() => set({ from: null, to: null })}>← Whole day</button>}
            </div>
            <Bars items={chart} />
            <div className="axis">
              <span>{r.timeline[0]?.label}</span>
              <span>{r.timeline[Math.floor(r.timeline.length / 2)]?.label}</span>
              <span>{r.timeline[r.timeline.length - 1]?.label}</span>
            </div>
            {r.basis === "flows" && <p className="note">UniFi doesn't identify this service, so everything here comes from its connection records.</p>}
            {r.unplacedBytes > 0.002 * (r.totals.bytes || 1) && (
              <p className="dim small" style={{ margin: 0 }}>
                <Bytes n={r.unplacedBytes} /> of the <Bytes n={r.totals.bytes} /> isn't drawn: it is counted, but UniFi {r.grain === "5min" ? "only kept an hourly total for it" : "no longer had hourly detail when it was saved"}.
              </p>
            )}
            {r.lostSpans?.some((s) => s.lumpBytes != null) && <p className="note warn">Some afternoons and evenings are counted in the totals but have no hours: NetLens misread them after UniFi's update to Network 11, and UniFi no longer has them hour by hour. They are hatched, not empty.</p>}
            {r.lostSpans?.some((s) => s.lumpBytes == null) && <p className="note warn">Some of this time was never saved — UniFi had already deleted the detail. It is hatched, not empty.{r.dailyFill?.totalBytes > 0 ? ` UniFi's daily report still has ${bytes(r.dailyFill.totalBytes)} for those days (device totals only).` : ""}</p>}
          </div>

          <div className="grid g3">
            <div className="card span2">
              <div className="card-head"><h2>Apps</h2><span className="hint">click one to filter</span></div>
              <div className="scroll-x">
                <table className="t">
                  <thead><tr><th>App</th><th>Category</th><th>Top devices</th><th className="num">Traffic</th></tr></thead>
                  <tbody>
                    {r.apps.slice(0, 40).map((a) => (
                      <tr key={a.appId} className="click" onClick={() => set({ app: String(a.appId) === String(q.app) ? null : a.appId })}>
                        <td>
                          <strong style={{ fontWeight: 500 }}>{a.app}</strong>
                          {a === explainRow && (
                            <span className="dim small" style={{ display: "block" }}>mostly {r.topDestinations[0].name} ({Math.round(r.topDestinations[0].share * 100)}%) · from connection records</span>
                          )}
                          <Meter share={a.totalBytes / appsMax} />
                        </td>
                        <td className="muted">{a.category}</td>
                        <td className="muted small">{(a.topDevices || []).map((d) => d.name).join(", ")}</td>
                        <td className="num"><Bytes n={a.totalBytes} /><Split down={a.bytesRx} up={a.bytesTx} /></td>
                      </tr>
                    ))}
                    {!r.apps.length && <tr><td colSpan={4} className="dim">No traffic counted.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="card">
              <div className="card-head"><h2>Categories</h2></div>
              {r.categories.slice(0, 10).map((c) => (
                <button
                  key={c.catId ?? c.category}
                  className="row"
                  style={{ gridTemplateColumns: "minmax(0, 1fr) auto", borderRadius: 10, border: String(q.cat) === String(c.catId) ? "1px solid var(--chip-line)" : undefined }}
                  onClick={() => c.catId != null && set({ cat: String(q.cat) === String(c.catId) ? null : c.catId, app: null })}
                >
                  <span className="stack"><span className="ellipsis">{c.category}</span><Meter share={c.totalBytes / catTotal} color="var(--ok)" /></span>
                  <span className="mono small" style={{ textAlign: "right" }}><Bytes n={c.totalBytes} /><Split down={c.bytesRx} up={c.bytesTx} /></span>
                </button>
              ))}
              {r.localServices?.length > 0 && (
                <>
                  <h2 style={{ marginTop: 6 }}>Inside your network</h2>
                  {r.localServices.slice(0, 6).map((s) => (
                    <button key={s.value} className="row" style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }} onClick={() => set({ app: s.value })}>
                      <span className="stack"><span className="ellipsis">{s.app}</span><span className="dim small">{s.topDevice}</span></span>
                      <span className="mono small" style={{ textAlign: "right" }}><Bytes n={s.bytes} /><Split down={s.down} up={s.up} /></span>
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>

          <div className="grid g2">
            {!q.mac && (
              <div className="card">
                <div className="card-head"><h2>Devices</h2><span className="hint">click to filter</span></div>
                {r.clients.slice(0, 15).map((c) => (
                  <button key={c.mac} className="row" style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }} onClick={() => set({ mac: c.mac })}>
                    <span className="stack"><span className="ellipsis">{c.name}</span><Meter share={c.totalBytes / Math.max(1, r.clients[0]?.totalBytes || 1)} /></span>
                    <span className="mono small" style={{ textAlign: "right" }}><Bytes n={c.totalBytes} /><Split down={c.bytesRx} up={c.bytesTx} /></span>
                  </button>
                ))}
              </div>
            )}
            <div className={`card ${q.mac ? "span2" : ""}`} style={q.mac ? { gridColumn: "1 / -1" } : undefined}>
              <div className="card-head"><h2>Sessions</h2><span className="hint">{r.sessionCount} over 1 MB</span></div>
              <div className="rows">
                {r.sessions.slice(0, 40).map((s, i) => (
                  <div key={i} className="row" style={{ gridTemplateColumns: "120px minmax(0, 1fr) auto" }}>
                    <span className="mono small dim">{s.at.split(", ").pop()} – {s.endAt.split(", ").pop()}</span>
                    <span className="stack">
                      <span>{s.site ? <>{s.site} <span className="dim">({s.app})</span></> : s.app} <span className="dim">on</span> <a href={href("device", s.mac, { d: q.d })}>{s.device}</a></span>
                      <span className="dim small ellipsis">{sessionDetail(s)}</span>
                    </span>
                    <span className="mono small" style={{ textAlign: "right" }}><Bytes n={s.bytes} /><Split down={s.down} up={s.up} /></span>
                  </div>
                ))}
                {r.sessionsOmitted?.count > 0 && (
                  <div className="row dim small" style={{ gridTemplateColumns: "1fr auto" }}>
                    <span>{r.sessionsOmitted.count} smaller sessions and background traffic</span>
                    <span className="mono" style={{ textAlign: "right" }}><Bytes n={r.sessionsOmitted.bytes} /><Split down={r.sessionsOmitted.down} up={r.sessionsOmitted.up} /></span>
                  </div>
                )}
                {!r.sessions.length && !r.sessionsOmitted?.count && <div className="dim">No sessions.</div>}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
