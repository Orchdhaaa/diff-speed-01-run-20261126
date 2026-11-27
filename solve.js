// Fast drop-in for makefun-diff 1.0.0.
//
// Same answer as makefun-diff's diffPatch for every input: the same line
// cutting, the same common prefix/suffix trim, the same Myers greedy search
// with the same deletion-before-insertion tie-break and the same snakes, and
// the same patch grammar (3 context lines, hunks merged at <= 6 kept lines
// apart, "%" after a line with no trailing newline).
//
// Speed comes from removing the reference's per-step object allocations:
// lines are interned to integer ids once per case (so every line comparison
// is one integer compare), and the search keeps its furthest-reaching x per
// (d, k) in flat typed arrays, so the edit script is recovered by
// backtracking instead of by linked path objects.
//
// Written from the makefun-diff 1.0.0 spec in the kit (baselines/
// makefun-diff/vendor/makefun-diff/index.js header); the vendored reference
// is used only as a differential-test oracle, nothing is copied from it.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Tokenize a text into line ids, interning each distinct line. */
function tokenize(text, map, strs, out) {
  const n = text.length;
  let start = 0;
  while (start < n) {
    const nl = text.indexOf('\n', start);
    let line;
    if (nl === -1) {
      line = text.slice(start);
      start = n;
    } else {
      line = text.slice(start, nl + 1);
      start = nl + 1;
    }
    let id = map.get(line);
    if (id === undefined) {
      id = strs.length;
      map.set(line, id);
      strs.push(line);
    }
    out.push(id);
  }
}

/**
 * The edit script of a[0..n) into b[0..m) as runs [{kind, count}], in order.
 * Faithful to the reference: d = 0, 1, ...; k from -d to d in steps of 2;
 * the furthest x wins, deletion on a tie; a move past either end is no
 * candidate; no edge pruning; the snake follows every equal run.
 *
 * Layout: rows[d] is an Int32Array of the furthest x per diagonal k, indexed
 * k + d + 2 (length 2d + 5, the two spare slots at each end read -2, "no
 * path", so the predecessors of the edge diagonals need no bounds check).
 * The step (deletion or insertion) is not stored: backtracking re-derives
 * it from the same values and the same tie-break. One predecessor read is
 * shared between neighbouring k: the insertion predecessor of k is the
 * deletion predecessor of k + 2.
 */
function editRuns(a, n, b, m) {
  const rows = [];
  // d = 0: the initial snake from (-1, -1).
  let row = new Int32Array(5);
  row.fill(-2);
  let x = -1;
  let y = -1;
  while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) { x++; y++; }
  row[2] = x;
  rows.push(row);
  if (x + 1 >= n && y + 1 >= m) return { runs: x >= 0 ? [{ kind: KEEP, count: x + 1 }] : [], d: 0 };

  let D = 0;
  let kEnd = 0;
  outer: for (let d = 1; d <= n + m; d++) {
    const prev = rows[d - 1];
    row = new Int32Array(2 * d + 5);
    row.fill(-2);
    rows.push(row);
    // rm = prev[k + d] is the deletion predecessor of k; ad = prev[k + d + 2]
    // the insertion predecessor. ad becomes the next k's rm.
    let rm = prev[0];
    let ad = prev[2];
    for (let k = -d; k <= d; k += 2) {
      const canRemove = rm !== -2 && rm + 1 < n;
      const canAdd = ad !== -2 && ad - k < m;
      if (canRemove || canAdd) {
        let xx;
        if (canRemove && (!canAdd || rm + 1 >= ad)) xx = rm + 1;
        else xx = ad;
        let yy = xx - k;
        while (xx + 1 < n && yy + 1 < m && a[xx + 1] === b[yy + 1]) { xx++; yy++; }
        row[k + d + 2] = xx;
        if (xx + 1 >= n && yy + 1 >= m) { D = d; kEnd = k; break outer; }
      }
      rm = ad;
      ad = k === d ? -2 : prev[k + d + 4];
    }
  }

  // Backtrack from (D, kEnd = n - m) to rebuild the runs, merging
  // consecutive runs of one kind (the reference's components do the same).
  // The step is re-derived from the stored furthest points and the tie-break.
  const rev = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let k = kEnd;
  for (let d = D; d >= 1; d--) {
    const idx = k + d + 2;
    const cur = rows[d][idx];
    const rm = rows[d - 1][k + d];
    const ad = rows[d - 1][k + d + 2];
    const canRemove = rm !== -2 && rm + 1 < n;
    const canAdd = ad !== -2 && ad - k < m;
    if (canRemove && (!canAdd || rm + 1 >= ad)) {
      push(KEEP, cur - (rm + 1));
      push(DELETE, 1);
      k = k - 1;
    } else {
      push(KEEP, cur - ad);
      push(INSERT, 1);
      k = k + 1;
    }
  }
  push(KEEP, rows[0][2] + 1);
  rev.reverse();
  return { runs: rev, d: D };
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Intern both texts' lines in one table: ids are shared, so the search
  // compares integers and the patch still reads the line strings back.
  const map = new Map();
  const strs = [];
  const aIds = [];
  const bIds = [];
  tokenize(input.old, map, strs, aIds);
  tokenize(input.new, map, strs, bIds);
  const a = Int32Array.from(aIds);
  const b = Int32Array.from(bIds);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const mid = editRuns(a.subarray(prefix, n - suffix), n - prefix - suffix, b.subarray(prefix, m - suffix), m - prefix - suffix);
  const runs = mid.runs;
  if (prefix > 0) runs.unshift({ kind: KEEP, count: prefix });
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', strs[a[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', strs[a[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', strs[b[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', strs[a[at]]));
  }
  return out.join('');
}
