# PHASE 6 POST-IMPLEMENTATION AUDIT

**Scope:** Fresh, independent pass against IMPLEMENTATION_SPEC_FINAL.md §11/§12.6/§13/§14, TASKS.md's
Phase 6 section, IMPLEMENTATION_MANIFEST.md, and PHASE_6_REPORT.md — re-running every command and
re-deriving every claim rather than trusting the report's own numbers. No implementation file was
modified during this pass (one throwaway measurement test was written, run, and deleted — net zero
change to `src/`, confirmed by a final clean test-suite run below). Session date 2026-08-27.

---

## 1. Fresh verification run (this session, not carried over)

```
npx tsc --noEmit                              → 0 errors
npx eslint . --ext .ts,.tsx                   → 0 errors
npx vitest run --reporter=verbose             → 9 test files, 67 tests, all passing
npm run build (tsc --noEmit && vite build)    → succeeds; pre-existing >500kB chunk-size warning only
npx vitest run src/sim/world.test.ts src/timeMachine/timeline.test.ts
                                                → merge gate (T1, T2, T2b): 21/21 passing (within the 67)
```

All commands run fresh this pass. Full 67-test listing captured; every T-numbered suite named in
IMPLEMENTATION_MANIFEST.md §5 (T1–T10) confirmed present and passing by name in the verbose output,
including the two target-scale measurement tests (`world.test.ts`, `timeline.test.ts`) which print their
own numbers on every run rather than caching a stale figure:

```
[measurement] steady-state tick cost: 0.599 ms/tick (target <= 4ms)
[measurement] full 500-destination routing sweep: 19.682 ms (expected ~5-10ms, >30ms flags a heap)
[measurement] tick cost: 0.631 ms/tick => derived K = 396
[measurement] snapshot size: 438602 bytes, capture time: 2.644 ms
[measurement] band-A seek to tick 446: 3.668 ms (budget 250ms)
[measurement] retained span at this K: 147.8 min (budget > 20 min)
```

(These are Phase 1/2's own pre-existing measurement tests, unmodified this phase — reproduced here only
to confirm they still pass and still self-report, not as new Phase 6 evidence.)

**Independent re-measurement of the two Phase 6 gate numbers**, via a fresh throwaway benchmark (written,
run twice, deleted this pass — not the report's own script):

```
{"p50":0.554, "p95":0.874, "max":15.914, ...}
{"p50":0.492, "p95":0.725, "max":14.144, ...}
```

Consistent with PHASE_6_REPORT.md's claimed post-staging range (13.1–15.8ms worst tick, ≤1.0ms p95) —
independently reproduced, not merely re-read.

---

## 2. Acceptance criteria — verified individually

### TASKS.md Phase 6 (6 boxes)

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | Dev HUD shows tick p95, fillBuffers time, draw calls, fps | **PASS** | Read `src/render/Scene.tsx` and `src/engine/simController.ts` fresh this pass. `Hud`'s `useFrame` callback builds: `` `tick ${tick} · tick p95 ${tickCostP95Ms.toFixed(2)}ms · fillBuffers ${lastFillBuffersMs.toFixed(2)}ms (${fillBufferCallsLastFrame}/frame) · draws ${info.calls} · tris ${info.triangles} · fps ${fpsRef.current.toFixed(0)}` ``. `devStats.tickCostP95Ms` is computed by a private `percentile95()` over a 128-sample `Float32Array` ring buffer populated once per real tick inside `frame()`; `lastFillBuffersMs` sums the timed `fillBuffers` calls for the frame. Grepped `src/` for `tickCostP95Ms\|lastFillBuffersMs` — exactly the two files that should reference them (`simController.ts` defines, `Scene.tsx` reads) |
| 2 | `cascade-primer` at target scale holds ≥55fps at 1× | **NOT VERIFIABLE (environment)** | Reconfirmed live this pass: `javascript_tool` against the running dev server returns `{"hidden":true,"visibilityState":"hidden"}` and `computer{screenshot}` fails ("the Browser pane is not displayed... not compositing frames") — same root cause recorded in PHASE_4_AUDIT.md §5, PHASE_5_AUDIT.md §5, and PHASE_6_REPORT.md, re-triggered independently rather than assumed. Non-visual proxy: sim cost at 1× is ~0.3–0.5ms/frame (0.5 ticks/frame × ≤1ms), a small fraction of the 16.6ms budget; `fillBuffers`/`useFrame`/render costs are unchanged Phase-4 code, not touched this phase (confirmed via the file-mtime sweep in §4) |
| 3 | If worker built: 60fps at 4× | **N/A** | Worker not built (§3) |
| 4 | If worker built: 3 buffer sets rotate correctly, frame ≤30Hz, stats/incidents ≤4Hz | **N/A** | Worker not built |
| 5 | If routing staging built: topology event causes no frame >20ms | **PASS** | Independently re-measured this pass (§1): worst staged-recompute tick 14.1–15.9ms across 2 fresh runs, plus the report's own 3 runs (13.1–15.8ms) — 5 data points total, all under 20ms, none close to the boundary |
| 6 | Any gate that did not trip is recorded as not tripped, with its measurement | **PASS** | Read `IMPLEMENTATION_MANIFEST.md` §7 fresh this pass: `gate_staged_routing: {tripped: true, evidence: "..."}` and `gate_web_worker: {tripped: false, evidence: "..."}` both present with numeric evidence strings, not placeholders |

### IMPLEMENTATION_SPEC_FINAL.md §12.6 acceptance criteria (verbatim, 6 bullets)

Re-read §12.6 in full this pass and cross-checked bullet-by-bullet against the table above: 1:1 mapping,
no additional criteria beyond TASKS.md's list this phase.

### §11 items 1–4 (structural, "always") — reconfirmed untouched

File-mtime sweep (§4 below) shows `sim/packets.ts`, `engine/bridge.ts`, and all three `render/`
mesh components (`Nodes.tsx`, `Links.tsx`, `Packets.tsx`, `useSimFrame.ts`) predate this phase's edit
window — instancing, pooling, and the SoA bridge are structurally unchanged, not merely claimed unchanged.

---

## 3. Gate verdicts — re-derived independently against §11's literal trip conditions

- **Item 5 (staged routing), trip condition "recompute stutter above ~30ms observed":** pre-staging
  figures in PHASE_6_REPORT.md (36.5–47.1ms, 3 runs) exceed 30ms on every run — re-confirmed by reading
  the report's table, and structurally consistent with this pass's post-staging figures being roughly
  half the pre-staging max (staging spreads ~500 destinations over ~5 ticks at ~100/tick, so a
  ~2.5–3× reduction in worst-tick cost is the expected shape of the fix, not an arbitrary improvement).
  **Trips. Built.** Confirmed present in source: `STAGED_DESTS_PER_TICK`, `beginOrRestartRoutingStage`,
  `advanceRoutingStage`, `isRoutingStageActive` all defined in `sim/routing.ts` (grepped, found).
- **Item 6 (worker), trip condition "tick p95 > 4ms OR 60fps not held at 4×":** tick p95 measured
  0.6–1.0ms across every run this pass and the report's — a 4–6× margin under 4ms, not a borderline
  reading. The fps-at-4× half is unmeasurable in this environment (§2 row 2); PHASE_6_REPORT.md's
  argument for why this would not change the build decision even if it somehow tripped — the worker
  offloads only `tick()`, and `tick()` cost is not the bottleneck by a wide margin — was re-read and
  independently checked against §11's own stated frame budget (sim ≤4ms, fillBuffers ≤1ms, useFrame
  writes ≤0.5ms, three.js render ≤6ms): even a 4×-speed spiral-guard-capped batch (4 ticks/frame) costs
  ≤4ms of sim time, still inside budget on its own. **Does not trip. Correctly not built.**

---

## 4. Touched-file ownership (IMPLEMENTATION_MANIFEST.md §1, re-verified against filesystem mtimes)

Fresh mtime sweep this pass (`find src -name "*.ts" -o -name "*.tsx" | xargs ls --time-style=full-iso`,
sorted):

| File | Manifest ownership | mtime this pass | Verdict |
|---|---|---|---|
| `src/sim/routing.ts` | `touched: [6]` | 20:20:57, Phase 6 window | ✅ matches manifest |
| `src/engine/simController.ts` | `touched: [6]` | 20:11:49, Phase 6 window | ✅ matches manifest |
| `src/sim/types.ts` | phase 1, no `touched` | 20:20:42, Phase 6 window | ⚠️ disclosed deviation |
| `src/sim/world.ts` | phase 1, no `touched` | 20:21:11, Phase 6 window | ⚠️ disclosed deviation |
| `src/sim/serialize.ts` | phase 2, no `touched` | 20:21:15, Phase 6 window | ⚠️ disclosed deviation |
| `src/timeMachine/timeline.ts` | phase 2, no `touched` | 20:21:26, Phase 6 window | ⚠️ disclosed deviation |
| `src/render/Scene.tsx` | phase 4, no `touched` | 20:11:57, Phase 6 window | ⚠️ disclosed deviation |

**Every other file in `src/`** (55 remaining `.ts`/`.tsx` files) carries an mtime from 12:16 through
20:00:16 — strictly before this Phase 6 window (20:11 onward) — confirmed via the fresh full sweep, not
inferred from the report. `state/`, `ui/`, `chaos/`, `render/Nodes.tsx`/`Links.tsx`/`Packets.tsx`/
`useSimFrame.ts`, `sim/packets.ts`, `sim/graph.ts`, `sim/hash.ts`, `sim/rng.ts`, `sim/traffic.ts`,
`engine/bridge.ts`, and every `*.test.ts` file are byte-identical to their pre-Phase-6 state (no mtime
change; no throwaway benchmark file present in the final tree — confirmed via `find src -iname
"_bench*" -o -iname "_audit*"` returning nothing after this audit's own cleanup).

**Deviation assessment, re-derived rather than re-asserted:** each of the five undeclared files was
checked against whether §12.6 task 2's literal requirement ("compute 100 destinations per tick into a
shadow table and swap when complete") could have been implemented without it:

- `types.ts` — the shadow/staging state (`RoutingStageState`) has to be a field on `World` for
  `timeline.ts` to read whether a stage is active (the capture-deferral decision, §5 below); there is no
  other shared, correctly-import-scoped location.
- `world.ts` — `tick()` step 3 is the only call site deciding full-vs-staged recompute; this is where the
  branch necessarily lives.
- `serialize.ts` — `deserialize` must initialize the two new fields (`routingEverComputed: false,
  routingStage: null`) or a restored `World` would have `undefined` there, a straightforward crash risk,
  not an optional nicety.
- `timeline.ts` — owns *when* snapshots are captured; the capture-deferral guard is definitionally its
  responsibility, not `routing.ts`'s or `world.ts`'s.
- `Scene.tsx` — the dev HUD (§12.6 task 1's literal deliverable) has lived here since Phase 4; no
  duplicate HUD component exists to touch instead.

**Verdict: five real, disclosed, additive-only deviations, each individually load-bearing for the
manifest's own §12.6 requirement.** Manifest's preamble ("this file indexes [the RFC] and adds nothing")
is the same authority clause PHASE_5_AUDIT.md invoked for its own `simController.ts` deviation — applied
consistently here, not selectively.

---

## 5. The staged-routing replay-correctness fix — re-verified, not re-asserted

Read `timeMachine/timeline.ts` fresh this pass. `onTick`:

```ts
onTick(world: World): void {
  this.latestTick = world.tick;
  this.log.advance(world.tick);
  if (world.tick % world.config.snapshotInterval === 0 || this.captureDeferred) {
    if (isRoutingStageActive(world)) {
      this.captureDeferred = true;
    } else {
      this.snapshots.capture(world);
      this.captureDeferred = false;
    }
  }
}
```

This is the mechanism that keeps replay correct under staging: a snapshot is only ever captured when
`world.routingStage === null`, so every restored World starts from a state where `routing` is a pure
function of currently-snapshotted status — exactly the pre-Phase-6 invariant — and the existing
"first tick after deserialize does one full synchronous recompute" (`routingEverComputed`, checked in
`world.ts` and `serialize.ts`, both confirmed present) reproduces it identically. From there, live and
replay execute the same `tick()` over the same event log in the same order, so the same staging restarts
happen at the same ticks in both.

**Verified, not just re-argued:** T2 and T2b (`timeline.test.ts`) re-run fresh this pass, both passing —
neither test file references `routingStage`/`captureDeferred` (grepped, zero hits), so this is a genuine
regression check on unmodified assertions, not a test written to match the new behavior. The
branching-semantics test and both band-retention tests also pass fresh, exercising `Timeline.onTick`'s
capture path directly.

---

## 6. Module-boundary / import-rule compliance

```
npx eslint . --ext .ts,.tsx   → 0 errors
```

`timeMachine/timeline.ts`'s only new import this phase is `isRoutingStageActive` from `../sim/routing`
— allowed (`timeMachine/` may import `sim/`, §2.3). Grepped `timeMachine/` for any `chaos/` import —
zero hits, invariant 1's `timeMachine ⊥ chaos` clause intact. `sim/routing.ts` still imports only from
`sim/` (`./graph`, `./types`). No new import was added to `engine/simController.ts` or `render/Scene.tsx`
this phase (both changes are internal field/method/text additions only).

---

## 7. Replay determinism and serialization compatibility

- Merge gate (T1, T2, T2b) — 21/21 passing, fresh (§1).
- T3 (`serialize.test.ts`, all 7 sub-tests) — passing, fresh (§1) — confirms the two new
  `deserialize`-side field initializations don't disturb the byte-stream contract; neither field is
  written to or read from the wire (`FORMAT_VERSION`/`PACKET_FIELD_COUNT` unchanged, confirmed by reading
  `serialize.ts`'s header constants this pass).
- Full suite — 67/67, same count as PHASE_5_CERTIFICATION.md's own recorded baseline (67) — no test
  added, removed, or requiring modification this phase.

**Replay determinism and serialization compatibility are intact, confirmed by a fresh run this pass, not
carried over from PHASE_6_REPORT.md's claim of the same.**

---

## 8. Architecture freeze and Phase leakage

- **No Phase 7 file or reference exists:** `ls src/engine/workerProtocol.ts src/engine/simWorker.ts` →
  both absent, confirmed this pass. `grep -rn "postMessage|Transferable|new Worker|workerProtocol|
  simWorker" src` → zero matches, confirmed this pass (not merely re-stated from the report).
  `IMPLEMENTATION_MANIFEST.md`'s `build_order` list ends at `phase6` — no Phase 7 is defined anywhere in
  the source-of-truth documents.
- **No new dependency:** `package.json` mtime predates this phase's window; re-read this pass — identical
  dependency list to Phase 0's.
- **§13 invariants**, re-checked by inspection this pass:
  1. Import boundaries — clean `eslint` (§6).
  2. Determinism — T1 passing (§1/§7).
  3. Per-frame data never through React/Zustand — the HUD writes to a DOM ref inside `useFrame`, the
     same Phase-4 pattern; no new Zustand write path exists (grepped `Scene.tsx` for `useSimStore`/
     `useUiStore` setter calls inside `useFrame` — none beyond the pre-existing `onPointerMissed`).
  4. All external influence via `SimEvent`/`EventLog` at step 0 — `applyEvent` is byte-identical to its
     pre-Phase-6 form (not in the touched-file list, §4); staging changes only *when* a routing
     consequence becomes visible, not what can trigger one.
  5. Snapshots exclude derived state / immutable config — `routingStage`/`routingEverComputed` confirmed
     absent from the wire format (§7); the capture-deferral guard is what keeps this true under staging.
  6. Named constants — `STAGED_DESTS_PER_TICK = 100` confirmed as a top-level `const` in `routing.ts`,
     not an inline literal.
- **§14.2 standing constraints:** none reversed. The §11 item 5 standing text ("expected to stay
  untripped" with the bucket queue) did not hold on this machine — a measurement outcome §14.3 explicitly
  treats as a valid basis for the gated *build* decision, not a change to the frozen *design*.

**No architecture drift. No Phase leakage beyond Phase 6. Architecture freeze intact.**

---

## 9. Technical debt

None scoped to a future phase — there is no future phase (`build_order` ends at `phase6`;
IMPLEMENTATION_SPEC_FINAL.md defines no Phase 7). The sole standing item, re-confirmed this pass rather
than assumed: the non-compositing Browser pane preventing live fps/visual verification, recorded
consistently since Phase 4, unrelated to and unaffected by this phase's changes.

---

## Verdict

All 6 TASKS.md Phase 6 acceptance boxes re-verified fresh: **PASS** on 1, 5, 6 (all measurable, all with
independently-reproduced evidence); box 2 is **NOT VERIFIABLE (environment)**, reconfirmed via a live
probe this pass, not assumed from the prior report; boxes 3–4 are **N/A**, worker correctly not built.
Merge gate 21/21 fresh. The staged-routing replay-correctness fix was independently re-derived and
re-verified against unmodified T2/T2b assertions. Touched-file ownership carries five disclosed,
additive-only, individually-necessary deviations beyond `touched: [6]`'s literal two files, each
re-justified against §12.6's own requirement in this pass. No architecture drift. No Phase 7 leakage. No
new dependency. Architecture freeze holds.

**ARCHITECTURE FREEZE MAINTAINED THROUGH PHASE 6.**
**READY FOR PHASE 6 CERTIFICATION.**
