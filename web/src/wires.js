// Lines on the Network map from a port to the equipment plugged into it (UU-C-354). They run only
// in the gaps between the cards of the grid, so none crosses a card. Plain geometry, tested by
// tests/wires.test.mjs; boxes are {left, top, right, bottom}.

const LANE = 6; // between lines that share a gap

const uniq = (vs) => [...new Set(vs.map(Math.round))].sort((a, b) => a - b);
const lane = (i, n, gap) => (i - (n - 1) / 2) * Math.min(LANE, (gap - 8) / Math.max(1, n - 1));

// Where each card goes (UU-C-360): the first row is filled from the left; after that each card goes
// right under the shortest column, so a long card does not push the next ones down. Only the columns
// touching its parent's are used, so its line needs no level stretch between cards.
// `parents`: each card's parent as an index (parents come first). Returns [{col, top}].
export function place(heights, parents, cols, gap) {
  const foot = Array(cols).fill(0);
  const out = [];
  heights.forEach((h, i) => {
    let col = i;
    if (i >= cols) {
      const at = out[parents[i]]?.col ?? 0;
      col = at;
      for (const c of [at - 1, at + 1]) if (c >= 0 && c < cols && foot[c] < foot[col]) col = c;
    }
    out.push({ col, top: foot[col] });
    foot[col] += h + gap;
  });
  return out;
}

// links: [{id, from: box, y, to: box, intoY}], y = where the port's row is, intoY = its lane under the
// front it goes into, if any. `edge`: the room
// left of the first column, used when the cards are one column. Returns {id: [[x, y], …]}.
const columns = (cards) => {
  const cols = uniq(cards.map((c) => c.left));
  return { cols, col: (b) => cols.indexOf(Math.round(b.left)) };
};
// The gap a line runs in: to the card's right, or to its left when it is in the last column.
const gapOf = (a, b, cols) => (b > a || (b === a && a < cols.length - 1) ? a + 1 : a);
// The gap it comes into its target from: the same one when it touches that card, else the nearest.
const entryOf = (a, b, cols) => {
  const g = gapOf(a, b, cols);
  return g === b || g === b + 1 ? g : b > a ? b : b + 1;
};

// Between a front panel and the card's edge (UU-C-396): each cable leaves its port into a strip of
// its own lanes under the panel. The port nearest the side it leaves by gets the top lane, so no two
// cables cross there. links: [{id, from, to, at: [x, y] of the port, strip: top of the strip, into}];
// `into`: {at, strip} of the port at the other end, when that card has a front too (UU-C-398). Gives
// the lane by id, and under ">id" the lane at the other end.
export function strips(links, cards) {
  const { cols, col } = columns(cards);
  const out = {};
  const ends = links.flatMap((l) => {
    const [a, b] = [col(l.from), col(l.to)];
    return [
      ...(l.at ? [{ id: l.id, card: l.from, at: l.at, strip: l.strip, right: gapOf(a, b, cols) === a + 1 }] : []),
      ...(l.into ? [{ id: `>${l.id}`, card: l.to, ...l.into, right: entryOf(a, b, cols) === b + 1 }] : []),
    ];
  });
  for (const card of new Set(ends.map((l) => l.card))) {
    const mine = ends.filter((l) => l.card === card);
    const order = [...mine.filter((l) => l.right).sort((p, q) => q.at[0] - p.at[0]), ...mine.filter((l) => !l.right).sort((p, q) => p.at[0] - q.at[0])];
    order.forEach((l, i) => { out[l.id] = l.strip + LANE * (i + 1); });
  }
  return out;
}
export const stripHeight = (n) => (n ? LANE * (n + 1) : 0);

export function routes(links, cards, gap, edge = gap) {
  const { cols, col } = columns(cards);
  const width = cards[0] ? cards[0].right - cards[0].left : 0;
  const gapX = (g) => (g === 0 ? cols[0] - edge / 2 : cols[g - 1] + width + gap / 2);
  const plan = links.map((l) => {
    const [a, b] = [col(l.from), col(l.to)];
    const g = gapOf(a, b, cols);
    const beside = g === b || g === b + 1; // the gap touches the target card
    // Cards facing each other across a gap get their lines at different heights.
    const endY = !beside ? l.to.top - gap / 2 : l.intoY ?? l.to.top + (g === b ? 22 : 38);
    return { ...l, a, b, g, beside, endY, right: g === a + 1, up: endY < l.y };
  });
  // Lines leaving a card in the same gap: the order that keeps them from crossing each other.
  for (const g of new Set(plan.map((p) => p.g))) {
    // Nearest to its card first; cards on the gap's right count from the other side.
    const near = (right) => plan.filter((p) => p.g === g && p.right === right).sort((p, q) => q.up - p.up || (p.up ? p.y - q.y : q.y - p.y));
    const all = [...near(true), ...near(false).reverse()];
    all.forEach((p, i) => { p.x = gapX(g) + lane(i, all.length, g === 0 ? edge : gap); });
  }
  const over = plan.filter((p) => !p.beside);
  for (const top of uniq(over.map((p) => p.to.top))) {
    const row = over.filter((p) => Math.round(p.to.top) === top).sort((p, q) => p.to.left - q.to.left);
    row.forEach((p, i) => { p.endY = p.to.top - gap / 2 + lane(i, row.length, gap); });
  }
  // Over the cards between, then down beside its target and in from the side.
  const beyond = (p) => {
    const left = entryOf(p.a, p.b, cols) === p.b;
    const x = left ? p.to.left - 5 : p.to.right + 5;
    return [[p.x, p.endY], [x, p.endY], [x, p.intoY], [left ? p.to.left : p.to.right, p.intoY]];
  };
  return Object.fromEntries(plan.map((p) => {
    const start = [p.right ? p.from.right : p.from.left, p.y];
    const end = p.beside
      ? [[p.x, p.endY], [p.g === p.b ? p.to.left : p.to.right, p.endY]]
      : p.intoY != null ? beyond(p) : [[p.x, p.endY], [p.to.left + 28, p.endY], [p.to.left + 28, p.to.top]];
    return [p.id, [start, [p.x, p.y], ...end]];
  }));
}

// The level stretches next to the two cards, short of the line's own corner: drawn again on top, over a
// gap, so that a line passing another reads as a bridge and not as a joint.
export function bridges(points, r = 7) {
  const flat = [[points[0], points[1]], [points[points.length - 1], points[points.length - 2]]];
  return flat.filter(([a, b]) => a[1] === b[1] && Math.abs(a[0] - b[0]) > r).map(([a, b]) => `M${a[0]} ${a[1]} H${b[0] + (a[0] > b[0] ? r : -r)}`);
}

// The points as an SVG path with rounded corners.
export function pathOf(points, r = 7) {
  let d = `M${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const [p, c, n] = [points[i - 1], points[i], points[i + 1]];
    const part = (q) => {
      const len = Math.hypot(q[0] - c[0], q[1] - c[1]) || 1;
      const k = Math.min(r, len / 2) / len;
      return `${c[0] + (q[0] - c[0]) * k} ${c[1] + (q[1] - c[1]) * k}`;
    };
    d += ` L${part(p)} Q${c[0]} ${c[1]} ${part(n)}`;
  }
  const last = points[points.length - 1];
  return `${d} L${last[0]} ${last[1]}`;
}
