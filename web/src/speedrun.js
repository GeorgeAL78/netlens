// The test itself (UU-C-395): a few streams at once, the first moments left out while the
// connection speeds up. Everything stays between this browser and NetLens.
const DOWN_MS = 7000, UP_MS = 6000, WARM_MS = 1500;
const now = () => performance.now();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function delay(signal) {
  const times = [];
  for (let i = 0; i < 12; i += 1) {
    const t = now();
    await fetch(`/api/roomtest/ping?${i}`, { cache: "no-store", signal });
    if (i > 1) times.push(now() - t); // the first ones also open the connection
  }
  const s = [...times].sort((a, b) => a - b);
  const steps = times.slice(1).map((t, i) => Math.abs(t - times[i]));
  return { ping: s[s.length >> 1], jitter: steps.reduce((a, b) => a + b, 0) / steps.length };
}

// Runs `streams` workers for `ms`; each reports bytes through `count`.
async function measure(ms, streams, worker, signal, onStep, phase) {
  const stop = new AbortController();
  const end = () => stop.abort();
  signal.addEventListener("abort", end);
  let bytes = 0, base = 0, from = null, failed = null;
  const t0 = now();
  const all = Array.from({ length: streams }, () => worker(stop.signal, (n) => (bytes += n)).catch((e) => { if (!stop.signal.aborted) failed = e; }));
  let mbps = null;
  while (now() - t0 < ms && !signal.aborted && !failed) {
    await wait(200);
    const t = now();
    if (from == null && t - t0 >= WARM_MS) [from, base] = [t, bytes];
    if (from != null && t - from > 300) mbps = ((bytes - base) * 8) / 1e3 / (t - from);
    onStep({ phase, mbps, share: Math.min(1, (t - t0) / ms) });
  }
  end();
  signal.removeEventListener("abort", end);
  await Promise.race([Promise.all(all), wait(1000)]);
  if (signal.aborted) throw new Error("Stopped");
  if (failed) throw failed;
  return mbps;
}

async function pull(signal, count) {
  while (!signal.aborted) {
    const res = await fetch("/api/roomtest/down", { cache: "no-store", signal });
    if (!res.ok) throw new Error("NetLens did not answer the test");
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      count(value.length);
    }
  }
}

// fetch can't report progress of what it sends; the older way can.
function push(blob) {
  return async (signal, count) => {
    while (!signal.aborted) {
      await new Promise((resolve, reject) => {
        const x = new XMLHttpRequest();
        let sent = 0;
        const stop = () => x.abort();
        signal.addEventListener("abort", stop, { once: true });
        x.upload.onprogress = (e) => {
          count(e.loaded - sent);
          sent = e.loaded;
        };
        x.onload = () => (x.status === 200 ? resolve() : reject(new Error("NetLens did not answer the test")));
        x.onerror = () => reject(new Error("The connection broke off"));
        x.onabort = () => resolve();
        x.onloadend = () => signal.removeEventListener("abort", stop);
        x.open("POST", "/api/roomtest/up");
        x.setRequestHeader("Content-Type", "application/octet-stream");
        x.send(blob);
      });
    }
  };
}

export async function runTest({ signal, onStep }) {
  onStep({ phase: "ping", mbps: null, share: 0 });
  const d = await delay(signal);
  const down = await measure(DOWN_MS, 4, pull, signal, onStep, "down");
  const part = new Uint8Array(65536);
  crypto.getRandomValues(part);
  const up = await measure(UP_MS, 3, push(new Blob(Array(128).fill(part))), signal, onStep, "up");
  return { ...d, down, up };
}
