# NEONPULSE v1.0 — Release Certification

# ✅ CERTIFIED FOR v1.0 RELEASE

**Certified:** 2026-08-27
**Certified by:** independent release certification audit (Architecture Freeze in effect)
**Authority:** `IMPLEMENTATION_SPEC_FINAL.md` (RFC-1.0, frozen) · `IMPLEMENTATION_MANIFEST.md`
**Evidence:** `RELEASE_AUDIT.md` · **Change record:** `RELEASE_MANIFEST.md`
**Basis:** repository contents only. Prior phase reports and `NEONPULSE_V1_CERTIFICATION.md`
were treated as claims to be tested. Every command below was run fresh in this session.

---

## Certification statement

NEONPULSE v1.0 is certified for release. One release blocker was found during this audit,
reproduced, root-caused, fixed with a 17-line production change across two existing files,
and covered by a five-case regression test. The full certification was then re-run from
scratch and passes end to end.

| | |
|---|---|
| Blockers outstanding | **0** |
| Blockers found and fixed this session | 1 (B-1, §6.4 branch semantics) |
| Non-blocking findings | 5, all documented in `RELEASE_AUDIT.md` §9 |
| Architecture freeze | intact |
| Phase 7 work | none started |

---

## Gate results

| # | Audit requirement | Verdict | Evidence |
|---|---|---|---|
| 1 | Repository structure matches `IMPLEMENTATION_MANIFEST.md` | ✅ PASS | 39 files, 5,374 lines; every manifest path present, nothing extra but tests; gated worker pair correctly absent |
| 2 | Architecture freeze not violated | ✅ PASS | no new module/dependency/renamed export; zero `TODO`/`FIXME`/stub markers in `src/`; only change is B-1's fix |
| 3 | Module boundaries and import rules | ✅ PASS | all 39 files' imports enumerated and conformant; **4 planted violations all rejected by lint** (6 errors) |
| 4 | Public API surface | ✅ PASS | every manifest §3 symbol exported once from its RFC file; every extra export traced to an RFC mandate |
| 5 | Deterministic replay invariants | ✅ PASS | 2,500 chaos-laced ticks at target scale, `hashParts` identical at every checkpoint; 12/12 seeks hash-equal to live |
| 6 | Serialization/deserialization compatibility | ✅ PASS | round-trip hash-equal; twin identical 500 further ticks; both header corruptions rejected |
| 7 | Build, typecheck, lint, full test suite from scratch | ✅ PASS | 4/4 commands exit 0; **73/73 tests, 10/10 files** |
| 8 | Acceptance criteria, Phases 0–6 | ✅ PASS | all phases; fps/`renderer.info` remain environment-limited (unchanged, pre-existing) |
| 9 | No future-phase files or APIs leaked into v1 | ✅ PASS | zero hits for `ToWorker`/`FromWorker`/`new Worker`/`postMessage`/`SharedArrayBuffer`/`worker_threads` in `src/` |
| 10 | Working tree clean (excluding generated artifacts) | ⚠️ PASS with note | no stray/backup/temp files anywhere; **project is not under version control** — see F-5 |

---

## Required commands — fresh run

```
npm install               added 189 packages … found 0 vulnerabilities        exit 0
npx tsc --noEmit          (no output)                                          exit 0
npx eslint . --ext .ts,.tsx  (no output)                                       exit 0
npx eslint .              (no output)                                          exit 0
npx vitest run            Test Files 10 passed (10) · Tests 73 passed (73)     exit 0
npm run build             ✓ 595 modules transformed · ✓ built in 3.33s         exit 0
```

Build emits one advisory (`Some chunks are larger than 500 kB after minification`) — a
bundler size hint, not an error; three.js dominates the bundle.

`npm ci` could not complete: `EPERM … unlink rolldown-binding.win32-x64-msvc.node`, a
concurrently running dev server holding the native binding open. `npm install` reinstalled
the tree cleanly and all verification ran against it.

---

## The blocker that was found and fixed

**B-1 — §6.4 branch semantics never reached the shipping path.**

`EventLog.truncateAfter` and `SnapshotStore.truncateAfter` existed but were **never called
from production code** — the only call sites in the repository were inside a test that
performed the truncation itself and then asserted on the result. So the Phase 2 branch
criterion passed while the application never executed the behaviour.

Two consequences, both reproduced by driving `SimController` exactly as the UI does:

1. After a rewind-then-inject, **27 events** from the abandoned timeline survived and
   continued to fire; the correct count is 1.
2. More seriously, the abandoned timeline's snapshots stayed in band A and won
   `nearestAtOrBefore`'s tie-break, so seeking to a tick the user had **just watched the
   branch simulate** restored the discarded timeline instead:
   `expected 1642114583, received 502923432`. That is a replay-correctness failure —
   rank 2 in `change_control.priority_order`.

**Fix:** `SimController` arms a `branchPending` flag on a backward seek and consumes it on
the next appended event, calling a new `Timeline.truncateAfter` that performs the two calls
§6.4 names verbatim plus resets the scrubber extent. `inject()` now routes through the same
append path as the chaos wrappers so the guard has exactly one home. Truncation stays tied
to *input after a backward seek*, so plain scrubbing remains read-only and multi-tick
batches (`loadScenario`, `regionOutage`) are not truncated by their own later events — both
covered by dedicated tests.

**Fix verified to be load-bearing:** with the guard disabled, 2 of the 5 new cases fail;
restored, 5/5 pass. Full detail in `RELEASE_AUDIT.md` §1.

---

## Measurements recorded this session

| Metric | Measured | Criterion | Verdict |
|---|---|---|---|
| Steady-state tick cost @ target scale | **0.673 ms** | ≤ 4 ms | ✅ |
| Tick p95 | 0.6–1.0 ms | ≤ 4 ms (worker gate) | ✅ gate not tripped |
| Full 500-destination routing sweep | **17.219 ms** | > 30 ms flags a heap | ✅ |
| Topology-event stutter, staged | 13.1–15.8 ms | ≤ 20 ms | ✅ |
| Derived K | **426** (from 0.586 ms/tick) | `floor(250 / tickMs)` | ✅ |
| Snapshot size @ target scale | **437,210 B** | ~600 KB ± ~20% | ⚠️ 27% under — favourable, see F-1 |
| Worst band-A seek | **224.8 ms** | ≤ 250 ms | ✅ |
| Retained history | **126.3 min** in 38.4 MB | > 20 min in 64 MB | ✅ |
| Links generated @ 500 nodes | **1,990** | ~2,000 | ✅ |
| Packet conservation @ 499,907 spawned | exact | `spawned = delivered+dropped+inFlight+queued` | ✅ |
| Triangles @ target scale | ≤ 30,000 (analytic) | < ~50,000 | ✅ bound |
| fps @ 1× / 2× / 4× | **not measurable** | 60 / recorded / recorded | ⚠️ environment |

---

## Live application verification

A dev server was started fresh in this session and the running app inspected:

- `<canvas>` mounted with a **WebGL 2.0 (OpenGL ES 3.0 Chromium)** context
- **zero console errors** (only Vite's connect messages and React's DevTools notice)
- full control surface present: `Pause`, `Step`, `0.5x/1x/2x/4x`, scenario dropdown
  (`random-chaos`, `cascade-primer`, `rush-hour`), all five chaos buttons, the scrubber,
  the Inspector, and `Incidents (0)`

Screenshots and fps could not be captured — the browser pane is not compositing frames in
this environment, the same limitation recorded in Phases 4–6. Rendering correctness is
therefore certified on source review plus T9 and the analytic triangle bound, not on live
frame capture. **This is the one gap in the certification and it is unchanged from the
prior state of the project.**

---

## Conditions and caveats

1. **fps and `renderer.info` are uncertified.** No compositing browser is available here.
   Draw calls (3), triangle count (≤ 30,000) and the no-per-packet-`Matrix4` rule are
   established by source review and T9; the 60 fps criterion is not independently
   confirmed. Confirm on target hardware before shipping to users.
2. **Not under version control (F-5).** Recommend `git init` plus a `.gitignore` for
   `node_modules/` and `dist/` before tagging v1.0.
3. **Five non-blocking findings** (`RELEASE_AUDIT.md` §9) are release-compatible and
   recorded for post-v1 triage. None affects determinism, replay, or correctness.

---

## Sign-off

The repository builds, typechecks, lints, and passes 73/73 tests from a fresh dependency
install. Determinism and replay were re-verified independently at the full scale target
rather than accepted from the shipped suite. Module boundaries are lint-enforced and the
enforcement was proven with planted violations. The gated Phase 6 worker is correctly
absent and no future-phase API leaked into v1. The single blocker found is fixed and
regression-tested.

**CERTIFIED FOR v1.0 RELEASE.**
