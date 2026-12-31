// How often a device is on the network, per weekday and hour (UU-C-394), over up to 90 days.
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const hh = (h) => `${String(h % 24).padStart(2, "0")}:00`;

export default function Usual({ usual, wired }) {
  if (!usual) return null;
  const title = wired ? "When it's usually on" : "When it's usually home";
  if (!usual.enough) return <div className="card"><h2>{title}</h2><span className="dim small">This needs 7 days of readings; there {usual.days === 1 ? "is 1" : `are ${usual.days}`} so far.</span></div>;
  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
        <span className="dim small">how often it was on your network, last {usual.days} days</span>
      </div>
      <div className="usual" role="table" aria-label={title}>
        {usual.week.map((row, d) => (
          <div key={d} role="row" className="usual-row">
            <span role="rowheader" className="dim small">{DAYS[d]}</span>
            {row.map((v, h) => (
              <span key={h} role="cell" className={`usual-cell ${v == null ? "none" : ""}`} style={v ? { "--on": v / 100 } : undefined} title={`${LONG[d]} ${hh(h)}–${hh(h + 1)}: ${v == null ? "not looked at yet" : `${v}% of the time`}`} aria-label={v == null ? "no readings" : `${v}%`} />
            ))}
          </div>
        ))}
        <div className="usual-row" aria-hidden="true">
          <span />
          {Array.from({ length: 24 }, (_, h) => <span key={h} className="dim usual-h">{h % 6 === 0 ? hh(h) : ""}</span>)}
        </div>
      </div>
      <span className="dim small usual-key">Never <i className="usual-cell" /><i className="usual-cell" style={{ "--on": 0.33 }} /><i className="usual-cell" style={{ "--on": 0.66 }} /><i className="usual-cell" style={{ "--on": 1 }} /> Always</span>
    </div>
  );
}
