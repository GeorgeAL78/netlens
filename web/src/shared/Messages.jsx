import { useEffect, useState } from "react";
import { ago, api, shortDate, useApi } from "../lib.js";
import { Failed, Loading } from "../ui.jsx";
import Watch from "./Watch.jsx";

// Messages to the owner (UU-C-381): where to send, what to tell, when to stay quiet, the weekly
// report, and what was sent. Saved keys never come back from the server; the field says one is kept.
const WAYS = [
  {
    id: "ntfy", name: "ntfy", sub: "Free phone app, no account",
    help: "Install the ntfy app, tap +, and subscribe to the same topic you save here.",
    fields: [["url", "Server"], ["topic", "Topic"], ["token", "Access token (only for your own server)", true]],
  },
  { id: "telegram", name: "Telegram", sub: "A bot of your own", help: "Ask @BotFather for a bot and its token. Write to the bot once, then ask @userinfobot for your chat number.", fields: [["token", "Bot token", true], ["chat", "Chat number"]] },
  { id: "pushover", name: "Pushover", sub: "Paid phone app", help: "Create an application on pushover.net for the token; the user key is on its first page.", fields: [["token", "Application token", true], ["user", "User key", true]] },
  { id: "webhook", name: "Webhook", sub: "Home Assistant and others", help: "NetLens sends JSON with title, message and level. In Home Assistant: an automation with a webhook trigger.", fields: [["url", "Address", true]] },
  { id: "email", name: "Email", sub: "Through your mail provider", help: "Most providers want an app password here, not your normal one. Port 587, or 465.", fields: [["host", "Mail server"], ["port", "Port"], ["user", "User name"], ["pass", "Password", true], ["from", "From"], ["to", "To"]] },
];
const KINDS = [
  ["internet", "The internet goes down or comes back"],
  ["equipment", "UniFi equipment goes offline, comes back or overheats"],
  ["device", "An unknown device joins"],
  ["limit", "A daily limit is passed"],
  ["threat", "A serious attack is blocked"],
  ["vpn", "Someone connects by VPN"],
  ["tunnel", "A VPN tunnel drops or comes back"],
];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const STATE = { queued: "Waiting", sent: "Sent", skipped: "Not needed", expired: "Too late" };

function Way({ w, c, onSaved }) {
  const [form, setForm] = useState({});
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (f, v) => setForm((x) => ({ ...x, [f]: v }));
  const dirty = Object.keys(form).length > 0;
  const say = (ok, text) => setMsg({ ok, text });
  async function run(work, done) {
    setBusy(true);
    setMsg(null);
    try {
      await work();
      say(true, done);
    } catch (err) {
      say(false, err.message);
    } finally {
      setBusy(false);
    }
  }
  const save = (more) => async () => {
    const next = await api("/api/notify", { method: "PUT", body: JSON.stringify({ channels: { [w.id]: { ...form, ...more } } }) });
    setForm({});
    onSaved(next);
  };
  return (
    <details className="card way" name="way">
      <summary>
        <span className="stack">
          <b>{w.name}</b>
          <span className="dim small">{w.sub}</span>
        </span>
        <span className={c.on ? "ok small" : "dim small"}>{c.on ? "On" : c.ready ? "Off" : "Not set up"}</span>
      </summary>
      <p className="muted small">{w.help}</p>
      <div className="way-fields">
        {w.fields.map(([f, label, secret]) => (
          <label key={f} className="stack">
            <span className="dim small">{label}</span>
            <input
              className="field"
              type={secret ? "password" : "text"}
              autoComplete="off"
              value={form[f] ?? (secret ? "" : c[f] || "")}
              placeholder={secret && c[`${f}Set`] ? "Saved — type to replace" : ""}
              onChange={(e) => set(f, e.target.value)}
            />
          </label>
        ))}
      </div>
      {w.id === "ntfy" && (
        <p className="muted small">
          On ntfy.sh anyone who knows the topic can read your messages, so use one nobody can guess.{" "}
          <button className="btn small" type="button" onClick={() => api("/api/notify/topic").then((r) => set("topic", r.topic)).catch((err) => say(false, err.message))}>Make one</button>
        </p>
      )}
      <div className="chips" style={{ alignItems: "center" }}>
        <button className="btn small primary" disabled={busy || (!dirty && c.on)} onClick={() => run(save({ on: true }), "Saved and on. Send a test to be sure.")}>{c.on ? "Save" : "Save and turn on"}</button>
        {c.ready && <button className="btn small" disabled={busy || dirty} title={dirty ? "Save first" : undefined} onClick={() => run(() => api("/api/notify/test", { method: "POST", body: JSON.stringify({ channel: w.id }) }), "Sent. It should be there in a moment.")}>Send a test</button>}
        {c.on && <button className="btn small" disabled={busy} onClick={() => run(save({ on: false }), "Off.")}>Turn off</button>}
        {msg && <span className={`small ${msg.ok ? "ok" : "bad"}`} role="status">{msg.text}</span>}
      </div>
    </details>
  );
}

function Report({ open }) {
  const { data, error, reload } = useApi(open ? "/api/notify/report" : null);
  if (!open) return null;
  if (error) return <Failed error={error} reload={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="msg-preview">
      <b>{data.title}</b>
      <span>{data.text}</span>
    </div>
  );
}

export default function Messages({ watch }) {
  const { data, error, loading, reload } = useApi("/api/notify", 60 * 1000);
  const [cfg, setCfg] = useState(null);
  const [fail, setFail] = useState("");
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    if (data) setCfg(data);
  }, [data]);
  if (error && !cfg) return <Failed error={error} reload={reload} />;
  if (!cfg) return loading ? <Loading /> : null;
  const put = (body) => {
    setFail("");
    api("/api/notify", { method: "PUT", body: JSON.stringify(body) })
      .then((next) => setCfg((c) => ({ ...c, ...next })))
      .catch((err) => setFail(err.message));
  };
  const on = WAYS.filter((w) => cfg.channels[w.id].on);
  return (
    <>
      <div className={`card ${on.length ? "" : "msg-off"}`}>
        <b>{on.length ? `Messages go to ${on.map((w) => w.name).join(" and ")}` : "Messages are off"}</b>
        <span className="muted small">
          {on.length
            ? "Each thing is told once. While the internet is down, messages wait and go out when it is back."
            : "Set up one way below. Only the message itself goes out, to the service you choose; until then NetLens sends nothing."}
        </span>
      </div>
      <section className="stack" style={{ gap: 10 }} aria-label="Where to">
        <h2 style={{ fontSize: 16 }}>Where to</h2>
        {WAYS.map((w) => <Way key={w.id} w={w} c={cfg.channels[w.id]} onSaved={(next) => setCfg((c) => ({ ...c, ...next }))} />)}
      </section>
      <Watch list={cfg.watch || []} put={put} ready={on.length > 0} start={watch} />
      <div className="grid g2" style={{ alignItems: "start" }}>
        <div className="card">
          <h2 style={{ fontSize: 16 }}>Tell me when</h2>
          {KINDS.map(([id, label]) => (
            <label key={id} className="tick">
              <input type="checkbox" checked={cfg.tell[id]} onChange={(e) => put({ tell: { [id]: e.target.checked } })} />
              {label}
            </label>
          ))}
          <label className="tick">
            <input type="checkbox" checked={cfg.quiet.on} onChange={(e) => put({ quiet: { on: e.target.checked } })} />
            Quiet at night: send it in the morning
          </label>
          {cfg.quiet.on && (
            <div className="chips" style={{ alignItems: "center" }}>
              <input className="field" type="time" aria-label="Quiet from" value={cfg.quiet.from} onChange={(e) => e.target.value && put({ quiet: { from: e.target.value } })} />
              <span className="dim small">to</span>
              <input className="field" type="time" aria-label="Quiet until" value={cfg.quiet.to} onChange={(e) => e.target.value && put({ quiet: { to: e.target.value } })} />
            </div>
          )}
          {fail && <span className="bad small" role="alert">{fail}</span>}
        </div>
        <div className="card">
          <h2 style={{ fontSize: 16 }}>Weekly report</h2>
          <label className="tick">
            <input type="checkbox" checked={cfg.report.on} onChange={(e) => put({ report: { on: e.target.checked } })} />
            One short message a week
          </label>
          <div className="chips" style={{ alignItems: "center" }}>
            <select className="field" aria-label="Day" value={cfg.report.day} disabled={!cfg.report.on} onChange={(e) => put({ report: { day: Number(e.target.value) } })}>
              {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
            <select className="field" aria-label="Hour" value={cfg.report.hour} disabled={!cfg.report.on} onChange={(e) => put({ report: { hour: Number(e.target.value) } })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>)}
            </select>
            <button className="btn small" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? "Hide preview" : "Preview"}</button>
          </div>
          <Report open={preview} />
        </div>
      </div>
      {cfg.log?.length > 0 && (
        <div className="card">
          <h2 style={{ fontSize: 16 }}>Recent messages</h2>
          <div className="rows">
            {cfg.log.map((m) => (
              <div key={m.key} className="row msg-row" style={{ cursor: "default" }}>
                <span className="mono small dim">{shortDate(m.ts)}</span>
                <span className="stack">
                  <span>{m.title}</span>
                  {m.error && m.state === "queued" && <span className="warn small">{m.error}</span>}
                </span>
                <span className={`small ${m.state === "sent" ? "ok" : "dim"}`} title={m.doneAt ? ago(m.doneAt) : undefined}>{STATE[m.state] || m.state}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
