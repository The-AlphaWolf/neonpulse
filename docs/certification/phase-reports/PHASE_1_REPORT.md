# PHASE 1 REPORT — Simulation Core

**Status:** Complete. Awaiting approval to start Phase 2.

## Notable finding: a real determinism bug, found and fixed during this phase

While measuring the routing sweep at target scale, `recomputeRouting` was taking ~44ms against a spec expectation of ~5–10ms (>30ms is the RFC's own heuristic for "a heap crept in"). Investigation (BFS cross-check, independent of `routing.ts`) confirmed the generated graph was fully connected, yet Dijkstra was only settling 328 of 500 nodes per destination.

**Root cause:** the bucket-queue's linked list reused a single `bucketNext[node]` slot per *node*. A node relaxed more than once (its distance improving — a decrease-key) got re-inserted into a better bucket, which silently overwrote that slot — corrupting whatever chain it had been part of in its *previous* bucket. Every entry originally linked after it in that older bucket became unreachable. This is a well-known pitfall of single-pointer-per-node bucket queues under decrease-key, and it would have produced **wrong, non-deterministic-looking routing** (nodes with no route despite being reachable) as soon as any real topology triggered more than one relaxation per node — which most do.

**Fix:** switched to per-*insertion* entries (`entryNode`/`entryNext`, allocated fresh per relax rather than reused per node) — the standard correct construction. [routing.ts](src/sim/routing.ts)

**Follow-on optimization:** with the bug fixed, the sweep still ran ~32–36ms even after JIT warm-up. Profiling showed the per-destination inner loop was redoing `.status === 'down'` string comparisons and object-property chases (`world.links[id].a`, `.b`, `.baseLatency`) 2×|E| times **per destination** (997,000+ times per sweep) for values that only change when a topology event fires. Precomputing a flattened (CSR) adjacency list once, with weight/exclusion arrays refreshed once per `recomputeRouting` call instead of once per destination, dropped it to **~17ms** — comfortably under the 30ms heap-heuristic, same order of magnitude as the 5–10ms estimate. Logged, not CI-enforced, per TASKS.md.

Both changes are algorithmic/perf-internal to `routing.ts`; no public API, data model, or file-ownership change.

## Files created (exactly per IMPLEMENTATION_MANIFEST.md §1, phase: 1)

```
src/sim/
├── types.ts        # every §4 interface, verbatim
├── rng.ts           # mulberry32 — sim's only randomness source
├── graph.ts          # topology generation (scale-free / ring-hub / grid)
├── routing.ts         # per-destination Dijkstra, Dial's bucket queue
├── traffic.ts          # deterministic Bernoulli-per-node spawn schedule
├── packets.ts           # SoA pool, ring queues, congestion, effectiveLatency
├── world.ts               # createWorld / applyEvent / tick
├── hash.ts                 # FNV-1a hash / hashParts
├── routing.test.ts          # T4, T4b
├── packets.test.ts           # T5, T5b, T6 + healthy-traffic zero-age-drop check
└── world.test.ts               # T1, T10 + hash-exclusion + structural + measurement
```

## Dependencies added

**None.** Pure TypeScript — matches TASKS.md exactly ("This phase imports no library at all").

## Spec-deviation note (dev-tooling only, same category as Phase 0)

T10's static check and the `.shift(`/`readPacket` structural checks need to read source files from a test (`node:fs`, `node:path`, `__dirname`). Added `@types/node` as a dev dependency and `"types": ["node"]` to `tsconfig.json` — dev-only, zero runtime/architecture impact, same class of necessity as Phase 0's `@typescript-eslint/*` addition.

## Validation results

| Check | Command | Result |
|---|---|---|
| Build | `npm run build` | ✅ pass, 0 TS errors, 0 warnings |
| Typecheck | `tsc --noEmit` | ✅ pass |
| Lint | `npm run lint` | ✅ pass, 0 errors |
| Tests | `vitest run` | ✅ **25/25 pass** across 3 files |

## Recorded measurements (target scale: 500 nodes, 2,000 links, 10,000-packet pool)

| Measurement | Value | Expectation | Status |
|---|---|---|---|
| Links generated | 1,990 | ~2,000 | ✅ within tuning margin |
| Steady-state tick cost | **0.42 ms/tick** | ≤ 4 ms | ✅ well under budget — **this is the number Phase 2 derives K from** |
| Full 500-destination routing sweep | **~17 ms** | ~5–10 ms expected; >30 ms flags a heap | ✅ under the heap-heuristic threshold; genuine Dial's bucket queue confirmed (see finding above) |
| 2,000-tick run at target scale | completes | — | ✅ |

`K = floor(250 / 0.42) ≈ 595` at a 250ms band-A target — Phase 2's own task is to derive and record this properly; noted here only because Phase 1 owns the input measurement.

## Acceptance criteria (TASKS.md Phase 1 — all eleven)

| # | Criterion | Status |
|---|---|---|
| 1 | T1 passes, including runs with mid-stream events | Pass |
| 2 | T4 passes including the equal-cost-tie loop-freedom walk | Pass |
| 3 | T4b, T5, T5b, T6, T10 pass | Pass |
| 4 | `hash()` excludes routing (mutate `world.routing`, hash unchanged) | Pass |
| 5 | `hashParts` localizes a single-packet mutation to `packets` only | Pass |
| 6 | Healthy-traffic run produces zero age-based drops | Pass |
| 7 | `routing` is `Int16Array`; `createWorld` asserts `nodeCount <= 32767` | Pass |
| 8 | Full 500-destination routing sweep measured and logged | Pass (~17ms, see finding above) |
| 9 | 2,000-tick run at target scale completes; tick cost logged | Pass (0.42ms/tick) |
| 10 | Zero allocations in steady-state tick; no `.shift(` in `src/sim/`; no `Packet` object allocated in `tick` | Pass |
| 11 | Steady-state tick cost recorded for Phase 2 | Pass (0.42ms/tick) |

**Required tests (7):** T1, T4, T4b, T5, T5b, T6, T10 — all pass (25 total assertions across the three test files, several tests split into multiple `it()` blocks for clarity beyond the 7 named IDs).

**Definition of Done:** all seven tests green, all eleven acceptance boxes ticked, tick cost recorded. `src/sim/` imports nothing outside `src/sim/` — enforced by the Phase 0 ESLint boundary rules, unchanged and still passing.

## Stop

Phase 1 complete. Not starting Phase 2 without explicit approval.
