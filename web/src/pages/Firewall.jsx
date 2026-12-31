import { bytes, href, shortDate, useApi } from "../lib.js";
import { Failed, Loading } from "../ui.jsx";

// Firewall rules (UU-C-270): UniFi's zone-based firewall in plain words. Your own rules in the
// order UniFi checks them (the first that matches decides), how often each blocked something in
// the last 7 days, how the zones treat each other when no rule matches, and UniFi's built-in
// rules. NetLens only reads them; they are changed in UniFi Network.

const when = (t) => (t ? shortDate(t) : "never");
const ACTION = { block: ["Block", "bad"], reject: ["Reject", "bad"], allow: ["Allow", "ok"] };

function Action({ a }) {
  const [label, cls] = ACTION[a] || [a, ""];
  return <span className={`tag ${cls}`}>{label.toUpperCase()}</span>;
}

// "Block the kids network → the apps FaceTime, YouTube · every day 21:00–07:00"
function Sentence({ r }) {
  const extra = [r.port, r.ipVersion, r.only, r.schedule ? `only ${r.schedule}` : null].filter(Boolean);
  return (
    <span>
      <span title={r.from.items.length > 6 ? r.from.items.map((x) => x.name || x).join(", ") : undefined}>{r.from.text}</span>
      <span className="dim"> → </span>
      <span title={r.to.items.length > 6 ? r.to.items.map((x) => x.name || x).join(", ") : undefined}>{r.to.text}</span>
      {extra.length ? <span className="dim"> · {extra.join(" · ")}</span> : null}
    </span>
  );
}

// What a rule (or filter) blocked in the last 7 days. A rule that is off now still shows what
// it blocked while it was on (UU-C-272).
function Blocks({ r, b = r.blocks, enabled = r.enabled }) {
  if (r.action === "allow") return <span className="dim">—</span>;
  if (!b) return <span className="dim">{enabled ? "none seen" : "off"}</span>;
  return (
    <a href={href("security", null, { r: "7d", rule: r.name })} title="Open these blocks on Protection">
      <span className="mono">{b.connections.toLocaleString()}</span> blocked{enabled ? "" : " while on"}
      <div className="small dim">{b.devices} device{b.devices === 1 ? "" : "s"}, {b.incidents} time{b.incidents === 1 ? "" : "s"}{enabled ? "" : " · off now"}</div>
    </a>
  );
}

const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60e3);
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

// Threat protection (UU-C-289): UniFi's intrusion prevention and the extras next to it, as set
// in UniFi under Settings › Security. NetLens only reads it.
const IPS_WORD = { ips: ["on", "Detect and block"], ids: ["warn", "Detect only, nothing blocked"], disabled: ["off", "Off"] };
function Threat({ t, filters }) {
  if (!t) return null;
  const onRules = (filters || []).filter((f) => f.enabled);
  const offRules = (filters || []).filter((f) => !f.enabled);
  const adRules = onRules.filter((f) => f.blocks.some((b) => /^ads/.test(b)));
  const [cls, word] = IPS_WORD[t.mode] || ["off", t.mode || "Unknown"];
  const yes = (v, on = "On", off = "Off") => <span className={`state ${v ? "on" : "off"}`}>{v ? on : off}</span>;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Threat protection</h2>
        <span className="hint">UniFi's intrusion prevention and its extras, as set in UniFi under Settings › Security. What it stopped is on Blocked.</span>
      </div>
      <div className="facts">
        <div className="fact">
          <span className="label">Intrusion prevention</span>
          <span><span className={`state ${cls}`}>{word}</span></span>
          {t.mode !== "disabled" && <span className="small dim">{t.categories != null ? `${t.categories} threat categories` : ""}{t.networks?.length ? ` · on ${t.networks.join(", ")}` : ""}</span>}
        </div>
        {/* Content Filtering rules replaced the old ad-blocking / DNS-filtering switches (UU-C-293):
            those flags stay off while a rule such as "kids" blocks ads, so the rules decide. */}
        <div className="fact">
          <span className="label">Content filtering</span>
          <span>{yes(onRules.length, `${onRules.length} rule${onRules.length === 1 ? "" : "s"} on`, filters ? "No rule on" : "Off")}</span>
          {onRules.map((f) => (
            <span key={f.id} className="small dim">
              {f.name}: {f.blocks.join(", ") || "nothing blocked"}{f.who.length ? ` · ${f.who.join(", ")}` : ""}{f.safeSearch.length ? ` · safe search ${f.safeSearch.join(", ")}` : ""}
            </span>
          ))}
          {offRules.length > 0 && <span className="small dim">Off: {offRules.map((f) => f.name).join(", ")}</span>}
        </div>
        <div className="fact">
          <span className="label">Ad blocking</span>
          <span>{yes(adRules.length || t.adBlocking, adRules.length ? `On for ${adRules.map((f) => f.name).join(", ")}` : "On")}</span>
          {!adRules.length && !t.adBlocking && <span className="small dim">No content-filtering rule blocks ads.</span>}
        </div>
        <div className="fact">
          <span className="label">Honeypot</span>
          <span>{yes(t.honeypots > 0, `${t.honeypots} set up`, "None")}</span>
          <span className="small dim">A decoy address that flags any device probing it.</span>
        </div>
      </div>
    </section>
  );
}

// Ports open to the internet and who used them (UU-C-395).
function OpenPorts({ p }) {
  const mine = p.rows.filter((r) => r.by === "rule");
  const theirs = p.rows.filter((r) => r.by === "device");
  const table = (rows) => (
    <div className="scroll-x">
      <table className="t reach open-ports">
        <thead><tr><th>Port</th><th>Leads to</th><th>Connections from the internet</th><th>Data</th><th>Last used</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.proto}${r.port}${r.to}`}>
              <td><span className="stack"><span className="mono">{r.port}{r.proto && r.proto !== "tcp_udp" ? ` ${r.proto.toUpperCase()}` : ""}</span>{r.name && <span className="dim small">{r.name}</span>}</span></td>
              <td data-label="Leads to"><span className="stack"><span>{r.device || r.to}</span><span className="dim small mono">{r.device ? r.to : ""}{r.toPort !== r.port ? ` port ${r.toPort}` : ""}</span>{r.only && <span className="dim small">only from {r.only}</span>}</span></td>
              <td data-label="Connections">{r.connections ? <span className="stack"><span className="mono">{r.connections.toLocaleString()}</span><span className="dim small">{r.addresses} address{r.addresses === 1 ? "" : "es"}{r.regions.length ? ` · ${r.regions.slice(0, 5).join(", ")}${r.regions.length > 5 ? "…" : ""}` : ""}</span></span> : <span className="dim">None seen</span>}{r.blocked > 0 && <span className="warn small block">{r.blocked} blocked</span>}</td>
              <td data-label="Data" className="mono small">{r.connections ? `↓ ${bytes(r.down)} ↑ ${bytes(r.up)}` : "–"}</td>
              <td data-label="Last used" className="small">{r.last ? shortDate(r.last) : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  const since = p.since ? `Use since ${shortDate(p.since)}, from UniFi's connection records.` : "NetLens has not read their use yet; it does so once an hour.";
  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>Opened by devices</h2>
          <span className="hint">A device asked the gateway to open these (UPnP), without you doing anything. They close again when it stops asking.</span>
        </div>
        {!p.known ? <p className="small dim" style={{ margin: 0 }}>UniFi did not say which ports devices opened.</p> : theirs.length ? table(theirs) : <p className="small dim" style={{ margin: 0 }}>None right now.</p>}
        {theirs.length > 0 && <span className="small dim">Don't want this? UniFi › Settings › Internet: turn UPnP off. Games and direct VPN links may then connect more slowly.</span>}
      </section>
      <section className="card">
        <div className="card-head">
          <h2>Opened by you</h2>
          <span className="hint">Port forwards set in UniFi.</span>
        </div>
        {mine.length ? table(mine) : <p className="small dim" style={{ margin: 0 }}>None.</p>}
      </section>
      {p.rows.length > 0 && <span className="small dim">{since} ↓ is data that came in, ↑ what your device sent back.</span>}
    </>
  );
}

const TABS = [
  ["rules", "Your rules", (d) => d.rules.length],
  ["ports", "Open ports", (d) => d.ports.rows.length],
  ["filters", "Filters"],
  ["defaults", "Defaults"],
  ["changes", "Changes", (d) => d.changes?.length],
];

export default function Firewall({ route }) {
  const tab = TABS.some(([id]) => id === route.query.t) ? route.query.t : "rules";
  const { data: d, error, loading, reload } = useApi("/api/firewall", 5 * 60 * 1000);
  const on = d?.rules.filter((r) => r.enabled).length || 0;
  const others = (d?.other || []).filter((g) => g.kind !== "Port forwards");
  const idle = (d?.rules || []).filter((r) => r.idle && !r.idle.same).length;
  return (
    <div className="page wide capped">
      <div className="page-head">
        <div className="titles">
          <span className="dim small">Protection · Firewall rules</span>
          <h1>Firewall rules</h1>
          {d && (
            <span className="muted">
              {d.rules.length} of your own ({on} on) · read from UniFi {when(d.at)}
              {d.stale ? <span className="warn"> · not refreshed for a while</span> : null}
            </span>
          )}
        </div>
      </div>
      {error && <Failed error={error} reload={reload} />}
      {!d && loading && <Loading />}
      {d && !d.at && (
        <section className="card">
          <p className="small dim" style={{ margin: 0 }}>NetLens has not read the firewall yet: it reads the rules once an hour from UniFi Network 9 or later (zone-based firewall).</p>
        </section>
      )}
      {d?.at && (
        <>
          <nav className="dtabs" role="tablist" aria-label="Firewall sections">
            {TABS.map(([id, label, n]) => {
              const count = n?.(d);
              return (
                <a key={id} href={href("firewall", null, id === "rules" ? {} : { t: id })} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""}>
                  {label}{count ? <span className="dim small"> {count}</span> : null}
                </a>
              );
            })}
          </nav>
          {tab === "rules" && (
            <>
          {idle > 0 && <div className="card warn small">{idle} rule{idle === 1 ? " never applies" : "s never apply"}, because another above {idle === 1 ? "it" : "them"} decides first. Marked below.</div>}
          <section className="card" aria-label="Your rules">
            <div className="card-head">
              <h2>Your rules</h2>
              <span className="hint">UniFi checks them from the top; the first rule that matches a connection decides. Change them in UniFi Network; NetLens only reads them.</span>
            </div>
            {d.rules.length ? (
              <div className="scroll-x">
                <table className="t fw-rules">
                  <thead>
                    <tr>
                      <th className="num">#</th>
                      <th>Rule</th>
                      <th>What it does</th>
                      <th>Last 7 days</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rules.map((r, i) => (
                      <tr key={r.id} className={r.enabled ? "" : "fw-off"}>
                        <td className="num mono dim">{i + 1}</td>
                        <td>
                          <strong>{r.name || "Unnamed rule"}</strong>
                          <div className="small">{r.enabled ? <span className="ok">on</span> : <span className="dim">off</span>}{r.logging ? <span className="dim"> · logged</span> : null}</div>
                          {r.description && <div className="small dim">{r.description}</div>}
                          {r.idle && <div className={`small ${r.idle.same ? "dim" : "warn"}`}>{r.idle.same ? `Does nothing extra: “${r.idle.by}” above it already ${r.idle.action}s the same` : `Never applies: “${r.idle.by}” above it already ${r.idle.action}s all of it`}</div>}
                          {r.fromObject && !/object/i.test(r.description || "") && <div className="small dim">made by UniFi from your Object "{r.fromObject}"</div>}
                        </td>
                        <td>
                          <Action a={r.action} /> <Sentence r={r} />
                          <div className="small dim">{r.from.zone} → {r.to.zone}</div>
                        </td>
                        <td><Blocks r={r} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="small dim" style={{ margin: 0 }}>You have no rules of your own: only UniFi's defaults apply (the Defaults tab).</p>
            )}
          </section>

          {d.objects?.length ? (
            <section className="card">
              <div className="card-head">
                <h2>Objects</h2>
                <span className="hint">A network or group of devices with its own blocks, routes and speed limits. UniFi turns each into rules.</span>
              </div>
              <div className="scroll-x">
                <table className="t fw-rules">
                  <thead><tr><th>Object</th><th>For</th><th>What it does</th></tr></thead>
                  <tbody>
                    {d.objects.map((o) => (
                      <tr key={o.id} className={o.enabled ? "" : "fw-off"}>
                        <td><strong>{o.name || "Unnamed"}</strong><div className="small">{o.enabled ? <span className="ok">on</span> : <span className="dim">off</span>}</div></td>
                        <td className="small">{o.who.join(", ") || "—"}</td>
                        <td>{o.text}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {d.qos?.length ? (
            <section className="card">
              <div className="card-head">
                <h2>Speed rules</h2>
                <span className="hint">UniFi's QoS: traffic put first, or held to a speed.</span>
              </div>
              <div className="scroll-x">
                <table className="t fw-rules">
                  <thead><tr><th>Rule</th><th>What it does</th></tr></thead>
                  <tbody>
                    {d.qos.map((q) => (
                      <tr key={q.id} className={q.enabled ? "" : "fw-off"}>
                        <td><strong>{q.name || "Unnamed"}</strong><div className="small">{q.enabled ? <span className="ok">on</span> : <span className="dim">off</span>}{q.schedule ? <span className="dim"> · only {q.schedule}</span> : null}</div></td>
                        <td>{q.text}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

            </>
          )}
          {tab === "ports" && (
            <>
          <OpenPorts p={d.ports} />
            </>
          )}
          {tab === "filters" && (
            <>
          <Threat t={d.threat} filters={d.filters} />
          {d.filters && (
            <section className="card">
              <div className="card-head">
                <h2>Content filters</h2>
                <span className="hint">UniFi answers lookups for these kinds of sites with nothing, so they never load. Not firewall rules, but they block too.</span>
              </div>
              {d.filters.length ? (
                <div className="scroll-x">
                  <table className="t fw-rules">
                    <thead>
                      <tr>
                        <th>Filter</th>
                        <th>Blocks</th>
                        <th>For</th>
                        <th>Exceptions</th>
                        <th>Last 7 days</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.filters.map((f) => (
                        <tr key={f.id} className={f.enabled ? "" : "fw-off"}>
                          <td>
                            <strong>{f.name || "Unnamed filter"}</strong>
                            <div className="small">{f.enabled ? <span className="ok">on</span> : <span className="dim">off</span>}{f.schedule ? <span className="dim"> · only {f.schedule}</span> : null}</div>
                          </td>
                          <td>
                            {f.blocks.join(", ") || "—"}
                            {f.block.length ? <div className="small dim" title={f.block.join(", ")}>and {f.block.length} site{f.block.length === 1 ? "" : "s"} of your own</div> : null}
                            {f.safeSearch.length ? <div className="small dim">safe search: {f.safeSearch.join(", ")}</div> : null}
                          </td>
                          <td className="small">{f.who.join(", ") || <span className="dim">everyone</span>}</td>
                          <td className="small dim">{f.allow.length ? `allowed anyway: ${f.allow.join(", ")}` : "—"}</td>
                          <td><Blocks r={{ name: f.name, action: "block" }} b={f.stopped} enabled={f.enabled} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="small dim" style={{ margin: 0 }}>No content filters.</p>
              )}
            </section>
          )}

          {d.dns && (
            <section className="card">
              <div className="card-head">
                <h2>Your DNS records</h2>
                <span className="hint">Names UniFi answers itself on your network, before asking the internet. Not firewall rules: they send a name to an address.</span>
              </div>
              {d.dns.length ? (
                <div className="scroll-x">
                  <table className="t">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Points to</th>
                        <th>Type</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.dns.map((r) => (
                        <tr key={r.id} className={r.enabled ? "" : "fw-off"}>
                          <td className="mono">{r.name}{r.enabled ? null : <span className="small dim"> (off)</span>}</td>
                          <td><span className="mono">{r.value}</span>{r.device ? <span className="small dim"> · {r.device}</span> : null}</td>
                          <td className="small dim">{{ A: "address (IPv4)", AAAA: "address (IPv6)", CNAME: "another name", MX: "mail server", TXT: "text", SRV: "service" }[r.type] || r.type}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="small dim" style={{ margin: 0 }}>No DNS records of your own.</p>
              )}
            </section>
          )}

            </>
          )}
          {tab === "defaults" && (
            <>
          <section className="card">
            <div className="card-head">
              <h2>When no rule matches</h2>
              <span className="hint">What UniFi does by default between its zones. "Answers allowed" = connections started from the other side get their replies.</span>
            </div>
            <div className="scroll-x">
              <table className="t fw-matrix">
                <thead>
                  <tr>
                    <th>From ↓ to →</th>
                    {d.matrix.map((z) => <th key={z.zone}>{z.zone}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {d.matrix.map((z) => (
                    <tr key={z.zone}>
                      <th>{z.zone}</th>
                      {z.cells.map((c) => (
                        <td key={c.to} className={c.action === "block" ? "fw-block" : c.action === "allow" ? "fw-allow" : ""}>
                          {c.action === "allow" ? "Allowed" : c.action === "block" ? "Blocked" : "—"}
                          {c.action === "block" && c.answers ? <div className="small dim">answers allowed</div> : null}
                          {c.own ? <div className="small dim">+ {c.own} rule{c.own === 1 ? "" : "s"} of yours</div> : null}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="small dim fw-zones">
              {d.zones.filter((z) => z.inUse).map((z) => (
                <li key={z.name}><strong>{z.name}</strong>: {z.words}{z.networks.length ? ` (${z.networks.join(", ")})` : ""}</li>
              ))}
              {d.zones.some((z) => !z.inUse) && <li>{d.zones.filter((z) => !z.inUse).map((z) => z.name).join(", ")}: no networks in them, so left out.</li>}
            </ul>
          </section>

          <details className="card">
            <summary><h2 style={{ display: "inline" }}>UniFi's built-in rules</h2> <span className="hint">{d.builtin.length} between the zones you use, checked after yours</span></summary>
            <div className="scroll-x">
              <table className="t">
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>What it does</th>
                    <th>Why</th>
                  </tr>
                </thead>
                <tbody>
                  {d.builtin.map((r) => (
                    <tr key={r.id} className={r.enabled ? "" : "fw-off"}>
                      <td>{r.name}<div className="small dim">{r.from.zone} → {r.to.zone}</div></td>
                      <td><Action a={r.action} /> <Sentence r={r} /></td>
                      <td className="small dim">{r.note || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          {others.length ? (
            <section className="card">
              <div className="card-head">
                <h2>Checked too</h2>
                <span className="hint">The rest of UniFi's Policy Engine, so nothing is left out.</span>
              </div>
              <ul className="fw-other">
                {others.map((g) => (
                  <li key={g.kind}>
                    <strong>{g.kind}</strong> <span className="small dim">· {g.note}</span>
                    {!g.read ? (
                      <span className="small dim"> · not available on this UniFi version</span>
                    ) : g.items.length ? (
                      <ul>
                        {g.items.map((x) => (
                          <li key={x.id} className={x.enabled ? "" : "fw-off"}>
                            {x.name ? <strong>{x.name}: </strong> : null}
                            {x.text}
                            {x.schedule ? <span className="dim"> · only {x.schedule}</span> : null}
                            {x.enabled ? null : <span className="dim"> (off)</span>}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="small dim"> · none</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

            </>
          )}
          {tab === "changes" && (
            <>
          <section className="card">
            <div className="card-head">
              <h2>Recent changes</h2>
              <span className="hint">What changed in the last 30 days, as NetLens saw it on its hourly read (so up to an hour after it was clicked).</span>
            </div>
            {d.changes?.length ? (
              <ul className="fw-other">
                {d.changes.slice(0, 30).map((c, i) => (
                  <li key={i}>
                    <span className="dim small">{shortDate(c.at)} ({ago(c.at)}) · </span>
                    {c.kind} <strong>{c.name}</strong> {c.what}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="small dim" style={{ margin: 0 }}>No changes seen yet. NetLens notes them from the first read after this update on; earlier changes show only through the blocks they caused.</p>
            )}
          </section>

            </>
          )}
        </>
      )}
    </div>
  );
}
