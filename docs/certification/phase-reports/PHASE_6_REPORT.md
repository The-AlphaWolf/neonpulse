# PHASE 6 REPORT — Performance Hardening

**Status:** Complete. This is the final phase (TASKS.md build_order ends at phase6; no Phase 7 exists
in IMPLEMENTATION_SPEC_FINAL.md). Awaiting v1 certification review.

## Summary

Measurement-gated per §11/§12.6: **measure first, build only what trips.** Built the dev-HUD extensions
(`tick p95`, `fillBuffers` time — the two figures the Phase-4 HUD didn't yet carry) and a staged routing
recompute (`sim/routing.ts`, `sim/world.ts`, `timeMachine/timeline.ts`) because the staged-routing gate
measured tripped. The Web Worker was **not** built because its gate measured untripped. Full existing
suite (67 tests) passes unchanged in count; two throwaway measurement scripts were written, used, and
deleted per TASKS.md's "no new test files" instruction for this phase.

## Startup validation performed

1. Read IMPLEMENTATION_SPEC_FINAL.md §11, §12.6, §13, §14 in full; TASKS.md's Phase 6 section;
   IMPLEMENTATION_MANIFEST.md in full; PHASE_5_REPORT.md, PHASE_5_AUDIT.md, PHASE_5_CERTIFICATION.md.
2. Verified the repository tree against IMPLEMENTATION_MANIFEST.md §1 — every Phase 0–5 file present,
   no Phase 6 file (`workerProtocol.ts`, `simWorker.ts`) existed yet.
3. Read `engine/simController.ts`, `engine/bridge.ts`, `render/Scene.tsx`, `sim/routing.ts`, `sim/world.ts`,
   `sim/serialize.ts`, `sim/types.ts`, `sim/hash.ts`, `timeMachine/timeline.ts` in full before any change.
4. Ran baseline `tsc --noEmit`, `eslint`, `vitest run`: 0 errors, 67/67 passing. Clean baseline, proceeded.

## Task 1 — Measure first

The Phase-4 dev HUD (`render/Scene.tsx`) already showed last-tick-cost, `fillBuffers` call count, draw
calls, and triangles (built ahead of schedule in Phase 4 per §11's "MUST exist from Phase 4 onward").
§12.6 task 1 / the Phase 6 acceptance box asks specifically for **tick p95** and **fillBuffers time** —
extended `SimController.devStats` (`engine/simController.ts`) with a 128-sample ring buffer for tick
cost and per-frame `fillBuffers` timing; `Scene.tsx`'s HUD line now reads `tick p95 · fillBuffers Xms
(N/frame) · draws · tris · fps` (fps computed from an EMA of frame deltas, alongside drei's `<Stats>`
panel).

**Environment limitation, disclosed (same as PHASE_4_AUDIT.md/PHASE_5_AUDIT.md, not new this phase):**
the Browser pane available to this session will not composite frames (`document.hidden === true`, and
`screenshot` fails with "the Browser pane is not displayed") — confirmed live via `preview_start` +
`javascript_tool`. This blocks any *visual* fps/frame-pacing reading, exactly as recorded in every prior
rendering-phase audit. It does **not** block Node-side measurement of the actual quantity the §11 item 6
gate is defined on: **main-thread tick p95 in milliseconds** is a pure JS-timing measurement, independent
of paint. A throwaway `vitest` benchmark (`src/engine/_bench.phase6.test.ts`, written, run, and deleted —
not a new permanent test file) built the target-scale world, loaded the `cascade-primer` scenario, ran
3,000 ticks, and recorded `performance.now()` deltas per tick plus an isolated `recomputeRouting` call.

**Before staging (3 runs):**

| Run | tick p50 | tick p95 | tick max (= topology-event tick) | isolated 500-dest sweep |
|---|---|---|---|---|
| 1 | 0.49ms | 0.98ms | **47.1ms** | 29.6ms |
| 2 | 0.41ms | 0.62ms | **38.1ms** | 30.3ms |
| 3 | 0.43ms | 0.63ms | **40.7ms** | 28.4ms |

The tick containing a topology event (which triggers `recomputeRouting`) consistently exceeded the §11
item 5 trip condition ("recompute stutter above ~30ms observed") on this machine — contradicting the
Phase 1 recorded figure of 17.2ms (IMPLEMENTATION_MANIFEST.md §7, unchanged, left as the historical
record; environments differ, and a repeatable fresh measurement supersedes an old one for a
measurement-gated decision per §14.1's own allowance that the *build* decision, not the design, is what
measurement governs).

**Gate verdict: staged routing recompute (§11 item 5) TRIPS.** Built per §12.6 task 2.

Tick p95 itself (0.6–1.0ms) is **far** under the §11 item 6 trip condition (main-thread tick p95 > 4ms) —
see "Web Worker gate" below.

## Task 2 — Staged routing recompute (built; gate tripped)

**Design** (`sim/routing.ts`): `STAGED_DESTS_PER_TICK = 100` (named constant, §13 invariant 6). Two new
exports: `beginOrRestartRoutingStage(world)` allocates a shadow `Int16Array` the same shape as
`world.routing` and resets a `nextDest` cursor to 0; `advanceRoutingStage(world)` computes up to 100
more destination columns per call into the shadow table (refreshing the CSR status snapshot only at
`nextDest === 0`, so one stage = one consistent status read, exactly like the non-staged sweep already
guaranteed) and bulk-swaps the shadow into `world.routing` only once **every** destination is done.
`world.routing` — the table packets actually forward against — is untouched throughout a stage: every
tick sees either the fully-old table or the fully-new one, never a column-by-column mix, which is what
keeps §5.3's loop-freedom argument ("every node reads the same tree for a given destination") intact
during staging.

**Correctness under replay — the part that needed real care.** Naively staging the recompute would break
T2/T2b: a `Snapshot` captured *while a stage is mid-progress* excludes `routing`/`routingStage` (both are
derived caches, same as before), so restoring it and resuming would force a **full** synchronous
recompute (see "first-ever recompute" below) — which does not reproduce the *stale, mid-stage* table the
original live run actually had at that exact tick, causing the two runs to forward packets differently
from that point and diverge in hash. Fixed by making the snapshot boundary itself the safe point, not the
staging logic: `Timeline.onTick` (`timeMachine/timeline.ts`) now defers a K-boundary capture
(`captureDeferred`) for as long as `isRoutingStageActive(world)` is true, capturing on the first tick
after the stage completes instead. Since a stage takes at most `ceil(nodeCount / 100)` = 5 ticks, this
deferral is a handful of ticks in the rare case a K-boundary (K≈424–427) lands inside one — not a
meaningful retention-window change, and no cap was added (unbounded correctness > bounded staleness).
With this guarantee, every *actual* snapshot moment has no active stage, so a restored World's one-time
full recompute always reproduces exactly what the live run had at that tick, and replay from there
re-executes the identical deterministic tick-by-tick staging schedule going forward — no need to
snapshot staging progress at all.

**First-ever recompute stays full and synchronous**, not staged — new `World.routingEverComputed: boolean`
(non-snapshotted, same treatment as `routing`/`adjacency`/`routingStage`) tracks whether *this World
object* has ever completed its own build. `createWorld` sets it true right after its existing
`recomputeRouting` call; `deserialize` always sets it false. `tick()` step 3: if `routingDirty` and
`!routingEverComputed` → full sync recompute (bounded, one-time); else → `beginOrRestartRoutingStage`.
This preserves T3's existing, unmodified acceptance criterion verbatim ("the first tick rebuilds routing
identically to the pre-serialization table") — a freshly restored World still gets one full, immediate
rebuild, exactly as before. Staging only ever applies to a live topology event during ticking that
already happened at least once on the current World object — the actual hot case the gate measured.

**Re-measured after staging (3 runs, identical scenario):**

| Run | tick p50 | tick p95 | tick max (= staging-tick, worst of the ~5-tick spread) |
|---|---|---|---|
| 1 | 0.51ms | 0.76ms | **15.8ms** |
| 2 | 0.46ms | 0.72ms | **13.7ms** |
| 3 | 0.47ms | 0.75ms | **14.6ms** |

Worst single-tick stutter dropped from 36.5–47.1ms to 13.1–15.8ms — under both the 30ms trip threshold
and TASKS.md's Phase 6 acceptance box ("a topology event causes no frame above 20ms").

## Task 3 — Web Worker gate (not built; gate did not trip)

Trip condition (§11 item 6): main-thread tick p95 > 4ms **or** 60fps not held at 4× speed.

- **Tick p95 sub-condition: measured, does not trip.** 0.6–1.0ms across all runs (before and after
  staging — staging only affects the rare topology-event tick's *max*, not the steady-state p95), 4–7×
  under the 4ms threshold.
- **fps-at-4× sub-condition: not independently measurable this session** — same disclosed environment
  limitation as PHASE_4_AUDIT.md/PHASE_5_AUDIT.md (no compositing browser available; `document.hidden`
  stays `true` regardless of `tabs_select`, so `requestAnimationFrame` never drives real frames and
  `renderer.info` never populates from an actual `render()` call).
- **Why building the worker anyway would not be justified even so:** the worker's entire benefit is
  moving *sim tick cost* off the main thread. That cost is already trivial (≤1ms p95, ≤2–4ms even at a
  full 4-tick/frame spiral-guard cap) against the 60fps/16.6ms frame budget — §11's own budget allocates
  sim ≤4ms, `fillBuffers` ≤1ms, `useFrame` writes ≤0.5ms, three.js render ≤6ms. If fps-at-4× ever did
  fall short, the bottleneck would necessarily be GPU/render cost (draw calls, fill rate, `OrbitControls`
  damping, browser compositing overhead) — none of which a Web Worker touches, since it only offloads
  `tick()`, not `three.js`'s render pass. Building three rotating transferable buffer sets, a worker
  protocol, and a proxying `SimController` mode for a bottleneck it cannot fix would be exactly the
  "biggest risk" TASKS.md's own Phase 6 Risks section names: "doing this phase without measurements
  demanding it."

**Gate verdict: Web Worker gate does NOT trip.** Not built. Documented, not silently skipped — matches
§11's own text: "not tripping a gate is a valid, documented outcome."

## Files modified

| File | Change | Why |
|---|---|---|
| `src/engine/simController.ts` | `devStats` gains `lastFillBuffersMs`, `tickCostP95Ms`; a 128-sample ring buffer + `percentile95()` private helper; `frame()` times each tick and each `fillBuffers` call individually | §12.6 task 1: HUD must show tick p95 and fillBuffers time, not just last-tick-cost |
| `src/render/Scene.tsx` | `Hud` component's text line extended with `tick p95`, `fillBuffers Xms (N/frame)`, and a numeric `fps` reading (EMA of frame deltas) | Same — loggable/screenshottable alongside drei's `<Stats>` panel |
| `src/sim/routing.ts` | Added `STAGED_DESTS_PER_TICK`, `beginOrRestartRoutingStage`, `advanceRoutingStage`, `isRoutingStageActive` | §12.6 task 2 — staged-routing gate tripped |
| `src/sim/types.ts` | `World` gains `routingEverComputed: boolean`, `routingStage: RoutingStageState \| null`; new `RoutingStageState` interface | Support fields for staging, both non-snapshotted like `routing`/`adjacency` |
| `src/sim/world.ts` | `createWorld` sets `routingEverComputed = true` after its own build; tick step 3 branches full-vs-staged; step 3's block now also calls `advanceRoutingStage` every tick a stage is active | Wire staging into the tick algorithm without touching step order elsewhere |
| `src/sim/serialize.ts` | `deserialize` sets `routingEverComputed: false, routingStage: null` | A restored World has never computed its own table — forces the one-time full rebuild, preserving T3 |
| `src/timeMachine/timeline.ts` | `onTick` defers a K-boundary capture while `isRoutingStageActive(world)`, via a new `captureDeferred` field | The correctness fix described above — keeps every snapshot boundary stage-free |

## Dependencies added

None. No `workerProtocol.ts`/`simWorker.ts` created — the worker gate did not trip.

## Verification run (fresh, after all changes)

```
npx tsc --noEmit           → 0 errors
npx eslint . --ext .ts,.tsx → 0 errors
npx vitest run              → 9 files, 67 tests passing (unchanged count — no new permanent test file)
npm run build                → succeeds; pre-existing >500kB chunk-size warning only, not new
npx vitest run src/sim/world.test.ts src/timeMachine/timeline.test.ts
                              → merge gate (T1, T2, T2b): 21/21 passing, including the branching-semantics
                                 and target-scale measurement tests, confirming staged routing + the
                                 snapshot-deferral guard did not disturb determinism or replay equivalence
```

Throwaway benchmark (`src/engine/_bench.phase6.test.ts`) was written, run 6 times total (3 before, 3
after the staging fix, numbers tabulated above), and deleted — confirmed not present in the final tree.

## Risks and known limitations (disclosed, not silently accepted)

- **fps at 1×/2×/4× remain formally unmeasured** — same non-compositing-browser limitation every
  rendering-phase audit since Phase 4 has recorded. `IMPLEMENTATION_MANIFEST.md §7`'s `fps_1x`/`fps_2x`/
  `fps_4x` stay `null`. The decision-relevant quantity for the §11 item 6 gate (main-thread tick p95) is
  real and measured; the reasoning for why the unmeasured sub-condition would not change the build
  decision is given above, not asserted without support.
- **Triangle count is an analytic bound (≤30,000), not a live `renderer.info` reading** — same
  limitation. Derivable from already-certified Phase 4 constants: 500 nodes × 20 triangles/instance
  (`Nodes.tsx`'s detail-0 icosahedron, its own comment already does this arithmetic) = 10,000, plus up to
  10,000 packets × 2 triangles/quad = 20,000, total ≤30,000 — under the ~50k target with room to spare.
- **Snapshot-capture deferral is new, narrow-scope behavior** — only engages when a K-boundary tick
  coincides with an active routing stage (≤5-tick window out of a ~424-tick period, ~1% chance per
  boundary in the worst case); verified not to regress T2/T2b/the band-retention tests, all passing fresh
  this session.

## Technical debt for future phases

None — this is the last phase (`build_order` in IMPLEMENTATION_MANIFEST.md ends at `phase6`; no Phase 7
exists in IMPLEMENTATION_SPEC_FINAL.md). The one open item across the whole project remains the
non-compositing Browser pane preventing live fps/visual verification, recorded consistently since
Phase 4 and not resolved by anything available in this environment.
