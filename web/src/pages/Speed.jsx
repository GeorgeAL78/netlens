import { useEffect, useRef, useState } from "react";
import { api, href, shortDate, speed, useApi } from "../lib.js";
import { Failed, Loading, Meter } from "../ui.jsx";
import { runTest } from "../speedrun.js";

// Speed test (UU-C-395): from this phone or computer to NetLens over your own Wi-Fi, kept per room.
const PHASE = { ping: "Checking the delay…", down: "Download", up: "Upload" };
const signalWord = (s) => (s == null ? null : `${Math.round(s)} dBm, ${s >= -60 ? "strong" : s >= -70 ? "good" : s >= -78 ? "weak" : "very weak"}`);
const where = (t) => (t.wired ? ["cable", t.ap] : [t.ap, t.band, signalWord(t.signal)]).filter(Boolean).join(" · ");
const NEW_ROOM = "\n"; // no room can be called this
const LAST_ROOM = "netlens.room", THIS_DEVICE = "netlens.thisdevice";
const label = (d) => d.label || d.name || d.mac;

export default function Speed() {
  const { data, error, loading, reload } = useApi("/api/roomtest", 0);
  const { data: devices } = useApi("/api/devices", 0);
  const [room, setRoom] = useState(() => localStorage.getItem(LAST_ROOM) || "");
  const [naming, setNaming] = useState(false); // typing a new room instead of choosing one
  const [mac, setMac] = useState(() => localStorage.getItem(THIS_DEVICE) || ""); // asked only when the address doesn't tell
  const [fixing, setFixing] = useState(null); // the saved test whose device is being changed
  const [open, setOpen] = useState(() => new Set()); // rooms showing their tests
  const [run, setRun] = useState(null); // { phase, mbps, share }
  const [done, setDone] = useState(null);
  const [err, setErr] = useState("");
  const stop = useRef(null);
  useEffect(() => () => stop.current?.abort(), []);

  const me = data?.me;
  const all = [...(devices?.devices || [])].sort((a, b) => label(a).localeCompare(label(b)));
  const online = all.filter((d) => d.online);
  // An iPhone can change its address: a remembered one that isn't connected is asked for again.
  const chosen = !me?.mac && online.find((d) => d.mac === mac);
  const choose = (v) => {
    setMac(v);
    if (v) localStorage.setItem(THIS_DEVICE, v);
    else localStorage.removeItem(THIS_DEVICE);
  };

  async function start() {
    setErr("");
    setDone(null);
    const abort = new AbortController();
    stop.current = abort;
    setRun({ phase: "ping", mbps: null, share: 0 });
    try {
      const r = await runTest({ signal: abort.signal, onStep: setRun });
      localStorage.setItem(LAST_ROOM, room.trim());
      await api("/api/roomtest", { method: "POST", body: JSON.stringify({ ...r, room, mac: chosen?.mac }) });
      setDone(r);
      setNaming(false);
      reload();
    } catch (e) {
      if (!abort.signal.aborted) setErr(e.message || "The test failed");
    } finally {
      setRun(null);
    }
  }
  const remove = async (id) => {
    await api(`/api/roomtest/${id}`, { method: "DELETE" }).catch((e) => setErr(e.message));
    reload();
  };
  const removeMany = async (tests, what) => {
    if (!window.confirm(`Delete ${what}? This cannot be undone.`)) return;
    setErr("");
    await api("/api/roomtest", { method: "DELETE", body: JSON.stringify({ ids: tests.map((t) => t.id) }) }).catch((e) => setErr(e.message));
    reload();
  };
  const correct = async (id, to) => {
    setErr("");
    await api(`/api/roomtest/${id}`, { method: "PUT", body: JSON.stringify({ mac: to }) }).then(() => setFixing(null)).catch((e) => setErr(e.message));
    reload();
  };
  const best = Math.max(1, ...(data?.rooms || []).map((r) => r.down || 0));
  // A list of the rooms so far: phones show no suggestions under a text field (UU-C-401).
  const known = data?.rooms.find((r) => r.room.toLowerCase() === room.trim().toLowerCase());
  const typing = naming || !data?.rooms.length || (room.trim() !== "" && !known);
  // Each room with its tests, newest first; tests without a room come last, with no middle of their own.
  const groups = !data ? [] : [...data.rooms, { room: null }]
    .map((r) => ({ ...r, tests: data.tests.filter((t) => (t.room || "").toLowerCase() === (r.room || "").toLowerCase()) }))
    .filter((r) => r.tests.length);
  const toggle = (key) => setOpen((was) => {
    const next = new Set(was);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const testRow = (t) => (
    <div key={t.id} className="row st-test" style={{ cursor: "default" }}>
      <span className="stack"><span>{shortDate(t.at)} <span className="dim small">· {t.name || "unknown device"}</span></span><span className="dim small">{[where(t), t.ping != null ? `${Math.round(t.ping)} ms` : null].filter(Boolean).join(" · ")}</span></span>
      <span className="mono small" style={{ textAlign: "right" }}>↓ {speed(t.down)}<span className="dim block">↑ {speed(t.up)}</span></span>
      <button className="btn small" onClick={() => setFixing(fixing === t.id ? null : t.id)} aria-expanded={fixing === t.id} aria-label={`Change the device of the test of ${shortDate(t.at)}`}>Change device</button>
      <button className="btn small" onClick={() => remove(t.id)} aria-label={`Delete the test of ${shortDate(t.at)}`}>Delete</button>
      {fixing === t.id && (
        <select className="field st-fix" value="" onChange={(e) => correct(t.id, e.target.value)} aria-label="The device that ran this test">
          <option value="">Which device ran this test?</option>
          {all.map((d) => <option key={d.mac} value={d.mac}>{label(d)}</option>)}
        </select>
      )}
    </div>
  );
  return (
    <div className="page">
      <div className="page-head">
        <div className="titles">
          <span className="dim small">Network</span>
          <h1>Speed test</h1>
          <span className="muted">How fast your Wi-Fi is where you stand. Open this page on your phone, name the room, and compare. It tests the way to NetLens, not your internet line; that test is on <a href={href("internet")}>Internet</a>.</span>
        </div>
      </div>
      {error && <Failed error={error} reload={reload} />}
      {!data && loading && <Loading />}
      {data && (
        <section className="card st-now" aria-label="Test">
          {run ? (
            <>
              <span className="muted">{PHASE[run.phase]}</span>
              <span className="st-big" aria-live="off">{run.mbps == null ? "…" : speed(run.mbps)}</span>
              <span className="st-bar" aria-hidden="true"><i style={{ width: `${Math.round(run.share * 100)}%` }} /></span>
              <button className="btn" onClick={() => stop.current?.abort()}>Stop</button>
            </>
          ) : (
            <>
              {done && (
                <div className="st-figs">
                  <span><span className="dim small">Download</span><strong>{speed(done.down)}</strong></span>
                  <span><span className="dim small">Upload</span><strong>{speed(done.up)}</strong></span>
                  <span><span className="dim small">Delay</span><strong>{done.ping == null ? "–" : `${Math.round(done.ping)} ms`}</strong></span>
                </div>
              )}
              <span className="stack">
                <span>{me?.name ? `Testing from ${me.name}` : chosen ? `Testing from ${label(chosen)}, as you chose` : "NetLens can't tell which device this is"}</span>
                {me?.name && <span className="dim small">{where(me)}</span>}
                {me?.proxied && <span className="dim small">You opened NetLens through a proxy, so the test goes through it too. Its own address on your network gives a truer result.</span>}
              </span>
              {!me?.mac && devices && (
                <div className="st-form">
                  <select className="field" value={chosen ? mac : ""} onChange={(e) => choose(e.target.value)} aria-label="This device">
                    <option value="">Which device is this?</option>
                    {online.map((d) => <option key={d.mac} value={d.mac}>{label(d)}</option>)}
                  </select>
                </div>
              )}
              <form className="st-form" onSubmit={(e) => { e.preventDefault(); start(); }}>
                {typing ? (
                  <>
                    <input className="field" value={room} onChange={(e) => { setRoom(e.target.value); setNaming(true); }} maxLength={40} placeholder="Room, for example Kids' room" aria-label="Room" />
                    {data.rooms.length > 0 && <button type="button" className="btn" onClick={() => { setNaming(false); setRoom(""); }}>My rooms</button>}
                  </>
                ) : (
                  <select className="field" value={known?.room || ""} onChange={(e) => { setNaming(e.target.value === NEW_ROOM); setRoom(e.target.value === NEW_ROOM ? "" : e.target.value); }} aria-label="Room">
                    <option value="">Which room?</option>
                    {[...data.rooms].sort((a, b) => a.room.localeCompare(b.room)).map((r) => <option key={r.room} value={r.room}>{r.room}</option>)}
                    <option value={NEW_ROOM}>New room…</option>
                  </select>
                )}
                <button className="btn primary" type="submit">{done ? "Test again" : "Start"}</button>
              </form>
              <span className="dim small">Takes about 15 seconds and can use a few GB of Wi-Fi traffic, none of it over the internet.</span>
            </>
          )}
          {err && <span className="bad small">{err}</span>}
        </section>
      )}
      {groups.length > 0 && (
        <section className="card" aria-label="Rooms">
          <div className="card-head">
            <h2>Rooms</h2><span className="hint">slowest first; the middle of each room's tests. Open a room to see them.</span>
            <button className="btn small st-all" onClick={() => removeMany(data.tests, data.tests.length > 1 ? `all ${data.tests.length} speed tests` : "the speed test")}>Delete all</button>
          </div>
          <div className="rows">
            {groups.map((r) => {
              const key = (r.room || "").toLowerCase(), opened = open.has(key), title = r.room || "No room";
              return (
                <div key={key} className="st-group">
                  <div className="row st-room" style={{ cursor: "default" }}>
                    <button className="st-open" aria-expanded={opened} onClick={() => toggle(key)}>
                      <span className="dim" aria-hidden="true">{opened ? "▾" : "▸"}</span>
                      <span className="stack"><span>{title}</span><span className="dim small">{[where(r), `${r.tests.length} test${r.tests.length > 1 ? "s" : ""}`].filter(Boolean).join(" · ")}</span></span>
                    </button>
                    {r.down != null || r.up != null ? <Meter share={(r.down || 0) / best} /> : <span />}
                    {r.down != null || r.up != null ? <span className="mono small" style={{ textAlign: "right" }}>↓ {speed(r.down)}<span className="dim block">↑ {speed(r.up)}</span></span> : <span />}
                    <button className="btn small" onClick={() => removeMany(r.tests, `${r.tests.length > 1 ? `the ${r.tests.length} tests` : "the test"} ${r.room ? `of ${r.room}` : "without a room"}`)} aria-label={`Delete the tests of ${title}`}>Delete</button>
                  </div>
                  {opened && <div className="st-tests">{r.tests.map(testRow)}</div>}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
