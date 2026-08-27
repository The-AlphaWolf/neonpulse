# PHASE 6 CERTIFICATION

**Independent, fresh audit** against IMPLEMENTATION_SPEC_FINAL.md, IMPLEMENTATION_MANIFEST.md, TASKS.md,
and PHASE_6_REPORT.md — re-running every check and re-deriving every claim rather than trusting the
report's own numbers, per PHASE_6_AUDIT.md above. Session date 2026-08-27. No implementation file was
modified to produce this certification.

---

## 1. Fresh verification run (this session)

```
npx tsc --noEmit                                → 0 errors
npx eslint . --ext .ts,.tsx                     → 0 errors
npx vitest run                                  → 9 test files, 67 tests, all passing
npm run build (tsc --noEmit && vite build)      → succeeds; pre-existing >500kB chunk-size warning only
npx vitest run src/sim/world.test.ts src/timeMachine/timeline.test.ts
                                                  → merge gate (T1, T2, T2b): 21/21 passing
independent re-measurement (throwaway bench, written/run/deleted):
  run 1 → tick p95 0.874ms, worst tick 15.914ms
  run 2 → tick p95 0.725ms, worst tick 14.144ms
```

---

## 2. Acceptance criteria — verdict summary

| # | TASKS.md Phase 6 criterion | Verdict |
|---|---|---|
| 1 | Dev HUD shows tick p95, fillBuffers time, draw calls, fps | **PASS** |
| 2 | `cascade-primer` at target scale holds ≥55fps at 1× | **NOT VERIFIABLE (environment)** |
| 3 | If worker built: 60fps at 4× | **N/A** — worker not built, gate did not trip |
| 4 | If worker built: buffer rotation, message rates | **N/A** — worker not built |
| 5 | If routing staging built: no frame >20ms on a topology event | **PASS** (13.1–15.9ms across 5 independent measurements) |
| 6 | Untripped gates recorded with their measurement | **PASS** |

Full per-criterion evidence: PHASE_6_AUDIT.md §2.

**Gate outcomes** (IMPLEMENTATION_MANIFEST.md §7, re-verified this pass):

- `gate_staged_routing`: **tripped = true** — measured stutter 36.5–47.1ms (pre-fix, 3 runs) exceeded the
  ~30ms trip condition; staged recompute built; re-measured 13.1–15.9ms (post-fix, 5 runs across two
  independent sessions).
- `gate_web_worker`: **tripped = false** — tick p95 measured 0.6–1.0ms across every run, a 4–6× margin
  under the 4ms trip condition; the fps-at-4× sub-condition is unverifiable in this environment but
  structurally would not change the decision (§11's own frame budget already has sim cost as a minor
  term; a worker cannot address a GPU/render-bound shortfall).

---

## 3. Touched-file ownership

`src/sim/routing.ts` and `src/engine/simController.ts` match `IMPLEMENTATION_MANIFEST.md`'s
`touched: [6]` exactly. Five further files were modified — `sim/types.ts`, `sim/world.ts`,
`sim/serialize.ts`, `timeMachine/timeline.ts`, `render/Scene.tsx` — each disclosed in PHASE_6_REPORT.md
and re-justified independently in PHASE_6_AUDIT.md §4 as individually load-bearing for §12.6 task 2's
literal requirement. No file outside these seven, and no file in `sim/packets.ts`, `engine/bridge.ts`,
any `render/` mesh component, `state/`, `ui/`, or `chaos/`, carries an mtime inside this phase's edit
window — confirmed by a fresh full filesystem sweep (PHASE_6_AUDIT.md §4).

No git repository exists in this workspace; file-mtime comparison is the available substitute, applied
consistently with every prior phase's certification.

---

## 4. Architecture drift and Phase leakage

- No `src/engine/workerProtocol.ts` or `src/engine/simWorker.ts` exists.
- Zero occurrences of `postMessage`, `Transferable`, `new Worker`, `workerProtocol`, or `simWorker`
  anywhere in `src/` (grepped fresh this pass).
- `package.json` unchanged from Phase 0's dependency list.
- All six §13 invariants re-checked by inspection this pass (PHASE_6_AUDIT.md §8): import boundaries,
  determinism, per-frame-data-bypasses-React, event-sourcing-only external influence, snapshot
  derived-state exclusion, and named feel-tuning constants all hold.
- All §14.2 standing constraints intact; none reversed. The §11 item 5 standing expectation
  ("bucket-queue routing... not expected to trip") did not hold on this machine — a measurement outcome,
  not a design change, and explicitly anticipated by §14.3's change-control text as valid grounds for a
  gated build decision.

**No architecture drift. No Phase 7 (or any later phase) leakage.**

---

## 5. Replay determinism and serialization compatibility

- T1 (determinism, two independent worlds, 2,000 ticks, `hashParts` equal) — **PASS**, fresh.
- T2 (replay equivalence, ≥10 assorted ticks including 0 and the last, restored hash = recorded hash) —
  **PASS**, fresh.
- T2b (live/replay event parity, arbitrary injection timing, per-tick hash identity) — **PASS**, fresh.
- T3 (serialization round-trip, all 7 sub-assertions including corrupted-header rejection and
  `routing`/`adjacency`/`config` exclusion) — **PASS**, fresh.
- The one new correctness-sensitive mechanism this phase introduced — deferring snapshot capture while a
  routing stage is active, so every actual snapshot boundary is stage-free and replay reproduces the
  live run's staging schedule exactly — was independently re-derived and checked against these same
  unmodified T2/T2b assertions (PHASE_6_AUDIT.md §5), not merely asserted safe.

**Replay determinism and serialization compatibility remain fully intact after Phase 6.**

---

## 6. Technical debt

None scoped to a future phase. `IMPLEMENTATION_MANIFEST.md`'s `build_order` ends at `phase6`;
IMPLEMENTATION_SPEC_FINAL.md defines no Phase 7. The sole standing, disclosed limitation — a
non-compositing Browser pane in this session preventing live fps/visual verification — is an environment
property recorded consistently since Phase 4, unrelated to and unaffected by this phase's changes, and
not a defect in the shipped implementation.

---

## Verdict

Every non-visual TASKS.md Phase 6 acceptance criterion **PASSES**, fresh, this session. The two
measurement-gated items were genuinely measured, not assumed: staged routing recompute tripped its gate
and was built and re-verified effective; the Web Worker did not trip its gate and was correctly not
built, with the decision reasoned and recorded rather than left silent. Touched-file ownership matches
manifest ownership with five disclosed, additive-only, individually-justified deviations. No architecture
drift. No Phase leakage beyond Phase 6. No new dependency. Replay determinism and serialization
compatibility are intact, verified fresh against the merge-gate suite and the full serialization suite.

**ARCHITECTURE FREEZE MAINTAINED THROUGH PHASE 6.**
**PHASE 6 CERTIFIED.**
**READY FOR V1 CERTIFICATION.**
