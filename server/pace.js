// How far apart are NetLens's readings (UU-C-358)? "Read UniFi every" can be 1 minute to a day, may
// have changed over time, and Refresh adds readings in between, so nothing may assume 5 minutes.
// Pure (no database), so tests/pace.test.mjs can check it. `times`: the readings, oldest first.
const DEFAULT = 5 * 60e3;

// The usual gap around reading i: the middle one of the few before and after it.
export function paceAt(times, i) {
  const gaps = [];
  for (let k = Math.max(1, i - 3); k <= Math.min(times.length - 1, i + 4); k += 1) gaps.push(times[k] - times[k - 1]);
  gaps.sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor((gaps.length - 1) / 2)] : DEFAULT;
}

// How long each reading stands for, in ms: until the next one. After a long gap (NetLens was off)
// and for the newest reading, the usual time.
export function lasted(times) {
  return times.map((t, i) => {
    const usual = paceAt(times, i);
    const gap = i + 1 < times.length ? times[i + 1] - t : usual;
    return gap <= usual * 1.5 ? gap : usual;
  });
}

// Did NetLens watch the time between reading i - 1 and i, or was it off?
export const watched = (times, i, least = 20 * 60e3) => i > 0 && times[i] - times[i - 1] <= Math.max(least, paceAt(times, i) * 1.5);
