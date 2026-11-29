// Fast line diff producing makefun-diff 1.0.0's patch, byte for byte.
//
// Design: split each text into lines once (a line ends after every "\n"; a
// trailing line without one still counts), intern the lines of both texts to
// small integer ids through one Map, then work only on Int32Arrays of ids so
// every equality test inside the search is an integer compare. The common
// prefix and suffix of the id arrays are trimmed, and between them a Myers
// greedy search runs on Int32Array V-vectors: on each diagonal it keeps the
// path reaching furthest into the old text, a deletion winning a tie against
// an insertion, with no move past either text's end and every snake (run of
// equal lines) followed to its end. For every edit count d the search stores
// a compact snapshot of the V values plus one choice byte per diagonal, so
// the backtrack walks the very path the greedy search found, tie-breaks
// included. The patch is assembled from string pieces in one array and a
// single join.

const CONTEXT = 3;

/** Split a text into lines, each keeping its "\n" when it has one. */
function splitLines(text) {
  const lines = [];
  const len = text.length;
  let start = 0;
  while (start < len) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      lines.push(text.slice(start));
      break;
    }
    lines.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  return lines;
}

/** Intern both texts' lines to integer ids; returns [oldIds, newIds]. */
function internLines(aLines, bLines) {
  const map = new Map();
  const a = new Int32Array(aLines.length);
  const b = new Int32Array(bLines.length);
  let next = 0;
  for (let i = 0; i < aLines.length; i++) {
    const line = aLines[i];
    let id = map.get(line);
    if (id === undefined) {
      id = next++;
      map.set(line, id);
    }
    a[i] = id;
  }
  for (let i = 0; i < bLines.length; i++) {
    const line = bLines[i];
    let id = map.get(line);
    if (id === undefined) {
      id = next++;
      map.set(line, id);
    }
    b[i] = id;
  }
  return [a, b];
}

/**
 * The edit events between the trimmed middles, as two parallel arrays of
 * kinds and counts in forward order. Kinds: 0 keep, 1 delete, 2 insert.
 * a and b are the middle slices (id arrays); the search is the greedy Myers
 * search described in the header, deletion winning ties.
 */
function middleEvents(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m === 0 ? [[], []] : [[2], [m]];
  if (m === 0) return [[1], [n]];

  const offset = n + m + 1;
  const width = 2 * (n + m) + 3;
  let vPrev = new Int32Array(width).fill(-1);
  let vCur = new Int32Array(width).fill(-1);

  // snapshots[d] = the V values after d edits, indexed by (k + d) / 2 for
  // k = -d, -d + 2, ..., d; choices[d] = the same indexing, 1 when the path
  // on that diagonal arrived by a deletion, 0 when by an insertion.
  const snapshots = [];
  const choices = [];

  // d = 0: the opening snake from the first lines.
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  vPrev[offset] = x;
  snapshots.push(Int32Array.of(x));
  choices.push(new Uint8Array(1));
  let foundD = x >= n && x - 0 >= m ? 0 : -1;
  let foundK = 0;

  for (let d = 1; foundD < 0 && d <= n + m; d++) {
    const snap = new Int32Array(d + 1);
    const choice = new Uint8Array(d + 1);
    for (let k = -d; k <= d; k += 2) {
      const idx = (k + d) >> 1;
      const delX = vPrev[offset + k - 1];
      const insX = vPrev[offset + k + 1];
      const canDel = delX >= 0 && delX < n;
      const canIns = insX >= 0 && insX - (k + 1) < m;
      if (!canDel && !canIns) {
        snap[idx] = -1;
        vCur[offset + k] = -1;
        continue;
      }
      let cx;
      if (canDel && (!canIns || delX + 1 >= insX)) {
        cx = delX + 1;
        choice[idx] = 1;
      } else {
        cx = insX;
      }
      let cy = cx - k;
      while (cx < n && cy < m && a[cx] === b[cy]) {
        cx++;
        cy++;
      }
      snap[idx] = cx;
      vCur[offset + k] = cx;
      if (cx >= n && cy >= m) {
        foundD = d;
        foundK = k;
        // Keep only the entries the backtrack can reach: the ones up to k.
        snapshots.push(snap);
        choices.push(choice);
        break;
      }
    }
    if (foundD < 0) {
      snapshots.push(snap);
      choices.push(choice);
      const swap = vPrev;
      vPrev = vCur;
      vCur = swap;
    }
  }
  if (foundD < 0) throw new Error('diff: the search ended without reaching both ends');

  // Backtrack from (n, m) at foundD/foundK, collecting events in reverse:
  // each step gives a snake (keep) followed backwards by its edit.
  const revKinds = [];
  const revCounts = [];
  let bx = n;
  let bk = foundK;
  for (let d = foundD; d >= 1; d--) {
    const choice = choices[d][(bk + d) >> 1];
    const prevSnap = snapshots[d - 1];
    const prevK = choice === 1 ? bk - 1 : bk + 1;
    const prevIdx = (prevK + d - 1) >> 1;
    const prevX = prevSnap[prevIdx];
    const beforeSnake = choice === 1 ? prevX + 1 : prevX;
    const snake = bx - beforeSnake;
    if (snake > 0) {
      revKinds.push(0);
      revCounts.push(snake);
    }
    revKinds.push(choice === 1 ? 1 : 2);
    revCounts.push(1);
    bx = prevX;
    bk = prevK;
  }
  if (bx > 0) {
    revKinds.push(0);
    revCounts.push(bx);
  }
  // Reverse into forward order, merging neighbours of the same kind.
  const kinds = [];
  const counts = [];
  for (let i = revKinds.length - 1; i >= 0; i--) {
    const kind = revKinds[i];
    if (kinds.length > 0 && kinds[kinds.length - 1] === kind) {
      counts[counts.length - 1] += revCounts[i];
    } else {
      kinds.push(kind);
      counts.push(revCounts[i]);
    }
  }
  return [kinds, counts];
}

/** makefun-diff 1.0.0's patch of input.old into input.new. */
export function run(input) {
  const aLines = splitLines(input.old);
  const bLines = splitLines(input.new);
  const n = aLines.length;
  const m = bLines.length;
  const [aAll, bAll] = internLines(aLines, bLines);

  // The common prefix of lines, then the common suffix of what remains.
  let prefix = 0;
  const prefixLimit = n < m ? n : m;
  while (prefix < prefixLimit && aAll[prefix] === bAll[prefix]) prefix++;
  let suffix = 0;
  const suffixLimit = (n < m ? n : m) - prefix;
  while (
    suffix < suffixLimit &&
    aAll[n - 1 - suffix] === bAll[m - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = aAll.subarray(prefix, n - suffix);
  const bMid = bAll.subarray(prefix, m - suffix);
  // Identical middles (the texts differ only in the trimmed parts, or not
  // at all) need no search: one keep event covers them.
  let identicalMid = aMid.length === bMid.length;
  for (let i = 0; identicalMid && i < aMid.length; i++) {
    if (aMid[i] !== bMid[i]) identicalMid = false;
  }
  const [kinds, counts] = identicalMid
    ? [[0], [aMid.length]]
    : middleEvents(aMid, bMid);

  // The change runs: stretches of deletions and insertions between kept
  // lines, each at old line o and new line p, deletions listed first when
  // the hunk is written out.
  const changes = [];
  let o = prefix;
  let p = prefix;
  let deleted = 0;
  let inserted = 0;
  // o and p start past the trimmed prefix, which is kept by construction.
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[i];
    const count = counts[i];
    if (kind === 0) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === 1) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) {
      h.push(c);
    } else {
      hunks.push([c]);
    }
  }

  const out = [
    `makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`,
  ];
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
      for (; at < c.o; at++) {
        const line = aLines[at];
        out.push(line.endsWith('\n') ? `=${line}` : `=${line}\n%\n`);
      }
      for (let i = 0; i < c.dels; i++) {
        const line = aLines[c.o + i];
        out.push(line.endsWith('\n') ? `-${line}` : `-${line}\n%\n`);
      }
      for (let i = 0; i < c.ins; i++) {
        const line = bLines[c.p + i];
        out.push(line.endsWith('\n') ? `+${line}` : `+${line}\n%\n`);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = aLines[at];
      out.push(line.endsWith('\n') ? `=${line}` : `=${line}\n%\n`);
    }
  }
  return out.join('');
}
