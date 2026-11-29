# Diff two texts faster

![Competition](https://make.fun/badge/diff-speed-01-run-20261126.svg)
![Rank](https://make.fun/badge/diff-speed-01-run-20261126/veneraxyz/diff-speed-01-run-20261126-entry-v1/rank.svg)
![Reward](https://make.fun/badge/diff-speed-01-run-20261126/veneraxyz/diff-speed-01-run-20261126-entry-v1/reward.svg)

A drop-in replacement for makefun-diff 1.0.0 that returns the exact same
patch for every input — the `makefun-diff/1` header, the same hunks with 3
lines of context, the same `%` marker for a final line without a newline —
while spending far less CPU time getting there. See the competition on
[make.fun](https://make.fun).

## Approach

- **Split once, compare integers.** Each text is cut into lines a single
  time (a line ends after every `\n`; a last line without one still counts),
  and every distinct line is interned to a small integer id through one
  `Map`. From then on, line equality is an integer compare on `Int32Array`s
  instead of a string compare.
- **Trim, then search.** The common prefix of the two id arrays is skipped,
  then the common suffix of what remains. Only the differing middle goes
  into the search.
- **Myers on typed arrays.** The greedy Myers search keeps, on each
  diagonal, the path reaching furthest into the old text, with a deletion
  winning a tie against an insertion, no move past either text's end, and
  every snake followed to its end — exactly the reference's rule. The
  V-vectors are `Int32Array`s, and for each edit count the search stores a
  compact snapshot of the V values plus one choice byte per diagonal, so
  the backtrack reproduces the very path the search found, tie-breaks
  included, without allocating a path object per candidate.
- **One join.** The patch is built as an array of string pieces and joined
  once at the end; there is no per-component object churn anywhere.

`main.ts` is the harness driver: it turns V8's incremental marking off,
reads `/input/cases.json`, answers each case with `run(input)` from
`solve.js`, and writes `/output/answers.json`.
