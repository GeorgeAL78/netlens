import { useState } from "react";
import { api, bytes, clock, go, href, speed, todayKey, useApi, wanNow, splitTip } from "../lib.js";
import { Bars, DayStep, Failed, Loading, Bytes, Split } from "../ui.jsx";
import { LiveMini } from "../live.jsx";
import { Icon } from "../icons.jsx";

// Home: what happened, in plain language (UU-C-087). One card per device, in three groups
// (UU-C-323): what needs you, what is worth knowing, and history, folded. The server groups the
// notes (server/overview.js); each opens to its details and links to the place that shows it in full.

const FILTERS = [
  ["all", "All"],
  ["usage", "Activity"],
  ["link", "Wi-Fi & wired"],
  ["security", "Protection"],
  ["equipment", "Network"],
];
const GROUPS = [
  ["needs", "Needs you"],
  ["know", "Worth knowing"],
];

function actionsFor(f, date, days) {
  const a = [];
  // Usage has 7 / 30 / 90 days: a 3- or 14-day view opens the next larger one.
  if (f.list) return [{ label: "Open in Usage", to: href("usage", null, days ? { r: Number(days) <= 7 ? "7d" : Number(days) <= 30 ? "30d" : "90d" } : { d: date }) }];
  if (f.alert) {
    a.push({ label: "Open in Usage", to: href("usage", null, { d: f.alert.day, mac: f.alert.mac, app: f.alert.app, cat: f.alert.cat }) });
    a.push({ label: "Limits", to: href("alerts") });
    return a;
  }
  // The burst's own day, which in a 3–30 day view is not necessarily today.
  if (f.span) a.push({ label: `See ${clock(f.span.from)} – ${clock(f.span.to)}`, to: href("usage", null, { d: new Date(f.span.from).toLocaleDateString("en-CA"), from: f.span.from, to: f.span.to }) });
  if (f.mac) a.push({ label: f.kind === "wifi" ? "Signal history" : "Open device", to: href("device", f.mac, { d: date }) });
  if (f.kind === "device" && f.mac) a.push({ label: "Name it", to: href("devices", null, { mac: f.mac }) }); // UU-C-118
  if (f.uid) a.push({ label: "Event details", to: href("security", null, { e: f.uid }) });
  if (f.rule) a.push({ label: "Firewall events", to: href("security", null, { rule: f.rule }) });
  if (f.ip) a.push({ label: "Investigate address", to: href("security", null, { ip: f.ip }) });
  if (f.device) a.push({ label: "Open in network map", to: href("network", null, { n: f.device }) });
  if (f.kind === "data") a.push({ label: "Update settings", to: href("settings", null, { s: "data" }) });
  return a;
}

const RANGES = [
  ["today", "Today"],
  ["7", "7 days"],
  ["30", "30 days"],
  ["90", "90 days"],
];

const dayOnly = (ts) => new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });

// "Did it help?": a Wi-Fi setting changed in UniFi, and its devices before and after.
// Devices that did as before are only counted (UU-C-331).
function Change({ c, hide }) {
  const word = { better: "Better", worse: "Worse", same: "Same" };
  const moved = c.devices.filter((d) => d.rows.some((r) => r.result !== "same"));
  const same = c.devices.length - moved.length;
  return (
    <article className="card change">
      <div className="ocard-head">
        <h3>Did it help? {c.title}</h3>
        <span className="dim small">{c.on.join(" and ")} · {dayOnly(c.at)} · {c.days} days before and after</span>
      </div>
      {(moved.length > 0 || c.air?.length > 0) && <table className="t">
        <thead><tr><th>{moved.length ? "Device" : "Radio"}</th><th>Before</th><th>After</th><th>Result</th></tr></thead>
        <tbody>
          {(c.air || []).map((r) => (
            <tr key={r.what}>
              <td>{r.what}<span className="dim small block">{c.on.join(" and ")}</span></td>
              <td className="mono">{r.before}{r.unit}</td>
              <td className="mono">{r.after}{r.unit}</td>
              <td className={r.result === "better" ? "ok" : r.result === "worse" ? "bad" : "dim"}>{word[r.result]}</td>
            </tr>
          ))}
          {moved.flatMap((d) => d.rows.map((r) => (
            <tr key={d.mac + r.what}>
              <td><a href={href("device", d.mac)}>{d.name}</a><span className="dim small block">{r.what}</span></td>
              <td className="mono">{r.before}{r.unit}</td>
              <td className="mono">{r.after}{r.unit}</td>
              <td className={r.result === "better" ? "ok" : r.result === "worse" ? "bad" : "dim"}>{word[r.result]}</td>
            </tr>
          )))}
        </tbody>
      </table>}
      {!c.devices.length && !c.air?.length && <p className="dim small" style={{ margin: 0 }}>No device used this radio long enough in these days to compare.</p>}
      {c.also?.length > 0 && <p className="dim small" style={{ margin: 0 }}>Also changed in these days: {c.also.map((o) => `${o.title} (${o.on.join(" and ")}, ${dayOnly(o.at)})`).join("; ")}.{(c.devices.length > 0 || c.air?.length > 0) && " Part of the difference may come from that."}</p>}
      <div className="chips">
        {same > 0 && <span className="dim small">{moved.length ? `${same} other device${same === 1 ? "" : "s"}: no clear change` : `No clear change on the ${same === 1 ? "device" : `${same} devices`} that used it.`}</span>}
        <button className="btn small onote-hide" style={{ marginLeft: "auto" }} title="Don't show this again" onClick={() => hide({ hideKey: c.id, level: "info", title: `Did it help? ${c.title}` })}>Hide</button>
      </div>
    </article>
  );
}

function NoteBody({ f, date, days }) {
  return (
    <div className="onote-body">
      {f.text && <p>{f.text}</p>}
      {f.list && (
        <div className="rows">
          {f.list.map((x, i) => (
            <div key={i} className="row" style={{ gridTemplateColumns: "22px minmax(0, 1fr) auto", cursor: "default" }}>
              <span className="dim small mono">{i + 1}</span>
              <span className="stack">
                {x.mac ? <a href={href("device", x.mac, { d: date })} className="ellipsis">{x.label}</a> : <span className="ellipsis">{x.label}</span>}
                {x.sub && <span className="dim small ellipsis">{x.sub}</span>}
              </span>
              <span className="mono small" style={{ textAlign: "right" }}>{/^[\d.]+ [KMGT]?B$/.test(String(x.value)) ? <Bytes text={x.value} /> : x.value}<Split down={x.down} up={x.up} /></span>
            </div>
          ))}
        </div>
      )}
      {f.hourly && (
        <Bars
          short
          items={f.hourly.map((v, i) => ({
            value: v,
            // One bar per hour for a day, per day for a range (UU-C-127).
            tip: `${f.barDays ? `day ${i + 1} of ${f.barDays}` : `${String(i).padStart(2, "0")}:00`} · ${bytes(v)}${splitTip(f.hourlyDown?.[i], f.hourlyUp?.[i])}`,
            color: !f.barDays && f.span && new Date(f.span.from).getHours() === i ? "var(--cell-5)" : "var(--cell-2)",
          }))}
        />
      )}
      <div className="chips">
        {actionsFor(f, date, days).map((a) => (
          <a key={a.label} className="btn small" href={a.to}>{a.label}</a>
        ))}
      </div>
    </div>
  );
}

function Note({ f, short, open, ...rest }) {
  return (
    <details className="onote" open={open}>
      <summary>
        <span className="onote-title">{short}{f.about && <span className="dim small block">{f.about}</span>}</span>
        <span className="dim small mono">{rest.days ? dayOnly(f.ts) : clock(f.ts)}</span>
        {/* On the line itself: inside the opened note nobody found it (UU-C-333). */}
        <button
          className="btn small onote-hide"
          title="Don't show this again — it comes back if it gets worse"
          aria-label={`Hide: ${f.title}`}
          onClick={(e) => {
            e.preventDefault(); // not a click on the line, which opens it
            rest.hide(f);
          }}
        >
          Hide
        </button>
      </summary>
      <NoteBody f={f} {...rest} />
    </details>
  );
}

function Card({ c, byId, ...rest }) {
  const items = c.items.map((i) => ({ ...i, f: byId.get(i.id) })).filter((i) => i.f);
  const bad = items.some((i) => i.f.level === "bad");
  const to = c.mac ? href("device", c.mac, { d: rest.date }) : c.device ? href("network", null, { n: c.device }) : null;
  return (
    <article className={`finding ocard lv-${c.group === "needs" ? (bad ? "bad" : "warn") : "none"}`}>
      {!c.single && (
        <div className="ocard-head">
          <h3>{to ? <a href={to}>{c.title}</a> : c.title}</h3>
          {items.length > 1 && <span className="dim small">{items.length} notes</span>}
        </div>
      )}
      <div className="onotes">
        {items.map((i) => <Note key={i.id} f={i.f} short={i.short} open={c.group === "needs" && items.length === 1} {...rest} />)}
      </div>
    </article>
  );
}

// What was looked at (UU-C-382): a quiet day says so, instead of an empty page.
function Checks({ list }) {
  if (!list?.length) return null;
  return (
    <div className="card checks" aria-label="What was checked">
      {list.map((c) => (
        <a key={c.id} href={href(c.page)} className={c.ok ? "" : "off"}>
          <span className={c.ok ? "ok" : "warn"}><Icon name={c.ok ? "check" : "arrow"} size={16} /></span>
          {c.text}
        </a>
      ))}
    </div>
  );
}

export default function Home({ route }) {
  const days = ["3", "7", "14", "30", "90"].includes(route.query.r) ? route.query.r : null;
  const date = route.query.d || todayKey();
  const picked = !days && route.query.d && route.query.d !== todayKey();
  const range = days || (picked ? "day" : "today");
  const [filter, setFilter] = useState("all");
  const [showHidden, setShowHidden] = useState(false);
  const path = days ? `/api/findings?days=${days}` : `/api/findings?date=${date}`;
  const { data, error, loading, reload } = useApi(path, range === "today" || days ? 5 * 60 * 1000 : 0);
  const inTopic = (f) => filter === "all" || (filter === "link" ? ["wifi", "wired", "device"].includes(f.kind) : f.kind === filter);
  const byId = new Map((data?.findings || []).map((f) => [f.id, f]));
  // A topic keeps only its own notes of a card, and the card moves to the group those belong to
  // (UU-C-339): a device's Wi-Fi note does not show under Protection.
  const ORDER = ["needs", "know", "history"];
  const cards = (data?.cards || [])
    .map((c) => ({ ...c, items: c.items.filter((i) => byId.has(i.id) && inTopic(byId.get(i.id))) }))
    .filter((c) => c.items.length)
    .map((c) => (filter === "all" ? c : { ...c, group: ORDER.find((g) => c.items.some((i) => (i.group || c.group) === g)) || c.group }));
  const history = cards.filter((c) => c.group === "history");
  const changes = filter === "all" || filter === "link" ? data?.changes || [] : [];
  // "Don't show this again" (UU-C-189), kept on the server; it comes back if it gets worse.
  const hide = (f, hidden = true) =>
    api("/api/findings/hidden", { method: "POST", body: JSON.stringify({ key: f.hideKey, level: f.level, title: f.title, hidden }) })
      .catch(() => {})
      .then(reload);
  const now = data?.now;
  const isToday = data ? data.today : date === todayKey();
  return (
    <div className="page">
      <div className="page-head">
        <div className="titles">
          <span className="dim small">{days ? `The last ${days} days, up to now` : isToday ? "So far today" : "On this day"}</span>
          <h1>{days ? `Your network, last ${days} days` : isToday ? "Today on your network" : "That day on your network"}</h1>
        </div>
        <div className="seg" role="group" aria-label="Period">
          {RANGES.map(([id, label]) => (
            <button key={id} className={range === id ? "on" : ""} onClick={() => (id === "today" ? go("home") : go("home", null, { r: id }))}>
              {label}
            </button>
          ))}
        </div>
        {/* Always there (UU-C-098): one day at a time, with the calendar on the date. Dimmed
            while a range is shown; using it switches back to single days. */}
        <div className={days ? "dimmed" : ""} title={days ? "Pick a single day" : undefined}>
          <DayStep date={days ? todayKey() : date} onDate={(d) => go("home", null, { d: d === todayKey() ? null : d })} />
        </div>
      </div>
      {error && <Failed error={error} reload={reload} />}
      {!data && loading && <Loading />}
      {data && (
        <div className="split" style={{ gap: 28 }}>
          <div className="main" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="finding-filters">
              <div className="seg" role="group" aria-label="Topic">
                {FILTERS.map(([id, label]) => (
                  <button key={id} className={filter === id ? "on" : ""} onClick={() => setFilter(id)}>{label}</button>
                ))}
              </div>
            </div>
            {changes.map((c) => <Change key={c.id} c={c} hide={hide} />)}
            {filter === "all" && <Checks list={data.checks} />}
            {!cards.length && !(filter === "all" && data.checks?.length) && <div className="card empty">{`Nothing to report${filter !== "all" ? " here" : ""} — a quiet ${data.today ? "day so far" : "day"}.`}</div>}
            {cards.length > 0 && !cards.some((c) => c.group === "needs") && <div className="dim small">Nothing needs you{filter !== "all" ? " here" : ""}.</div>}
            {GROUPS.map(([id, label]) => {
              const some = cards.filter((c) => c.group === id);
              return some.length ? (
                <section key={id} className="ogroup" aria-label={label}>
                  <h2>{label} <span className="dim small">{some.length}</span></h2>
                  {some.map((c) => <Card key={c.id} c={c} byId={byId} date={date} days={days} hide={hide} />)}
                </section>
              ) : null;
            })}
            {history.length > 0 && (
              <details className="card ohistory" open={history.length === cards.length || undefined}>
                <summary><b>Just history</b> <span className="dim small">{history.length} · updates, your own rules, top devices and apps</span></summary>
                <div className="onotes">
                  {history.flatMap((c) => c.items).filter((i) => byId.has(i.id)).map((i) => <Note key={i.id} f={byId.get(i.id)} short={byId.get(i.id).title} date={date} days={days} hide={hide} />)}
                </div>
              </details>
            )}
            {data.hidden?.length > 0 && (
              <div className="card" style={{ gap: 8 }}>
                <button className="btn small quiet" style={{ alignSelf: "flex-start" }} onClick={() => setShowHidden(!showHidden)} aria-expanded={showHidden}>
                  Hidden ({data.hidden.length}) {showHidden ? "▴" : "▾"}
                </button>
                {showHidden &&
                  data.hidden.map((f) => (
                    <div key={f.id} className="row small" style={{ gridTemplateColumns: "minmax(0, 1fr) auto", cursor: "default" }}>
                      <span className="ellipsis dim">{f.title}</span>
                      <button className="btn small" onClick={() => hide(f, false)}>
                        Show again
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
          <aside className="home-aside">
            {/* Live (UU-C-258): only while looking at today. */}
            {data.today && !days && <LiveMini />}
            <div className="card">
              <span className="dim small">{data.today ? "Right now" : days ? `Last ${days} days` : "That day"}</span>
              <div className="kv">
                {now?.internet && (
                  <div>
                    <span>Internet</span>
                    <span className="stack" style={{ alignItems: "flex-end", gap: 2 }}>
                      {now.internet.isp && <span>{now.internet.isp}</span>}
                      <span className={now.internet.status === "ok" ? "ok" : "warn"}>
                        {now.internet.status === "ok" ? "OK" : now.internet.status || "unknown"}
                        {now.internet.latency != null ? ` · ${now.internet.latency} ms` : ""}
                      </span>
                      {now.internet.ip ? <span className="mono small">{now.internet.ip}</span> : null}
                      {now.internet.availability != null ? <span className="mono small dim">up {+Number(now.internet.availability).toFixed(2)}%</span> : null}
                      {data.today && wanNow(now.internet, now.internet.link) ? <span className="mono small">{wanNow(now.internet, now.internet.link)}</span> : now.internet.link ? <span className="mono small dim">WAN link {speed(now.internet.link)}</span> : null}
                    </span>
                  </div>
                )}
                {(data.today || days) && (
                  <div>
                    <span>Devices online</span>
                    <span className="mono">
                      {now.online.total} <span className="dim">({now.online.total - now.online.wired} Wi-Fi · {now.online.wired} wired)</span>
                    </span>
                  </div>
                )}
                <div>
                  <span>Traffic</span>
                  <span className="mono" style={{ textAlign: "right" }}><Bytes n={now.trafficBytes} /><Split down={now.trafficDown} up={now.trafficUp} /></span>
                </div>
                <div>
                  <span>Blocked</span>
                  <a href={href("security")} className={now.blocked ? "bad mono" : "mono"}>
                    {now.blocked}
                  </a>
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
