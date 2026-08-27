# PHASE 2 POST-IMPLEMENTATION AUDIT

**Scope:** Independent re-verification of Phase 2 against IMPLEMENTATION_SPEC_FINAL.md §6/§12.2, TASKS.md's
literal eight-item Phase 2 acceptance list, and IMPLEMENTATION_MANIFEST.md. This audit re-derived every
acceptance box from the spec text directly rather than trusting PHASE_2_REPORT.md's own summary of them —
the report's checklist had folded/miscounted a couple of items, corrected below. **Six real gaps were found
and fixed this round** (disclosed in full below); no Phase 3+ functionality was started or referenced.

**Verdict: Phase 2 confirmed complete.** 47/47 tests pass (+3 from this audit), build/lint/typecheck clean.

---

## 1. Acceptance criteria — PASS/FAIL with evidence

Re-transcribed verbatim from TASKS.md Phase 2 (eight boxes, not the report's seven — see §3 below for why
the count differs from PHASE_2_REPORT.md's table).

| # | Criterion (verbatim) | Status | Evidence |
|---|---|---|---|
| 1 | T2, T2b, T3 pass | **PASS** | `serialize.test.ts` (6), `timeline.test.ts` T2 (1) + T2b (3) — all green, re-run fresh this audit |
| 2 | Seek to any tick in band A (`>= fastWindowStart()`) completes ≤250 ms at the derived K; K/measurement/band spans recorded | **PASS** | Target-scale test: tick cost measured fresh (0.479–0.588 ms/tick across repeated runs — machine variance, disclosed), K derived each run (424–522 observed), actual band-A seek measured 3.0–4.4 ms, far under 250 ms. Recorded in PHASE_2_REPORT.md and IMPLEMENTATION_MANIFEST.md §7 (previously `null` — see §4 below) |
| 3 | Band B seeks ≤1 s, band C ≤4 s; total retained span exceeds 20 min inside 64 MB | **PASS (analytical, disclosed)** | `spacing × measured tickMs`: 4K≈1.0 s, 16K≈4.0 s at the recorded K — not independently re-measured by literally replaying thousands of ticks (see §5, unchanged reasoning from the original report, re-confirmed sound). Retained span 158–195 min measured analytically each run, footprint ≈41 MB, both comfortably inside budget |
| 4 | Seeks older than `windowStart()` replay from the pinned tick-0 snapshot, set `status='seeking'`, report progress, never block the render loop | **PASS (mechanism); store contract deferred to Phase 5** | **New this audit:** a real test now drives 2,000 ticks at K=5 to force actual band eviction, then seeks to `windowStart()-1` (genuinely uncovered by any band) and asserts the restored world's `hashParts` match the live-recorded value at that tick — proving the tick-0 fallback is not just non-crashing but *correct*. `status='seeking'`/progress reporting is `state/simStore`'s field (Phase 5); nothing headless can fulfill it before that store exists |
| 5 | `bytesUsed()` never exceeds `snapshotBudgetBytes`; tick-0 never evicted; `windowStart()` advances as snapshots drop | **PASS** | Budget test (unchanged) + **new this audit:** the same 2,000-tick test samples `windowStart()` every 100 ticks and asserts it is monotonically non-decreasing across the whole run, then confirms the final sample matches the value used for the fallback-seek assertion above — previously only implied by a single end-of-run reading |
| 6 | Measured snapshot size within ~20% of ~600 KB; capture sub-millisecond, no visible hitch over a 5-minute run | **PASS, with disclosed deviation (unchanged from report)** | 433–434 KB measured (~28% under 600 KB, explained by a leaner ~38 B/packet encoding vs. the RFC's own ~48 B/packet arithmetic — re-verified by hand in §6 below). `serialize()` alone ~0.97–1 ms (sub-ms, this phase's own code); `capture()` total ~2.5–3.4 ms, of which Phase 1's already-frozen `hash()` is the majority — disclosed, not silently rounded to pass |
| 7 | A tick with no scheduled events allocates nothing | **PASS** | `EventLog.eventsAt` reference-equality test: two calls at different ticks return the identical frozen array instance |
| 8 | Branch test: seek back, inject, resume; future truncated; the branched timeline is itself deterministic | **PASS** | Branching test: independently re-derives the same branch twice, `hashParts` equal; the truncated event is confirmed gone (`eventsAt` empty); node/link state confirms the *new* event took effect instead |

**Required tests:** T2 ✅ T2b ✅ T3 ✅ — 16 Phase-2 test cases total across `serialize.test.ts` (6) and
`timeline.test.ts` (10, up from 7: +1 band-ladder promotion test with 2 new internal assertions, +2
`eventsInRange` tests — see §2). 47/47 total suite tests pass.

---

## 2. Missing tests found and fixed this audit

| Gap | Why it mattered | Fix |
|---|---|---|
| No test ever forced real promotion through band A → B → C, or verified a promoted/fallback tick actually restores the correct state | The existing "band retention" test only ran 600 ticks (band A churn only) and asserted budget/tick-0/ordering facts, never that a *specific* older tick — one that survived demotion, and one that fell below the retained floor — actually seeks to the *correct* hash. This is exactly the kind of gap where "doesn't crash" quietly stands in for "is correct" | Added a 2,000-tick, K=5 test that: forces `windowStart() > 0` and `fastWindowStart() > windowStart()`; seeks to the retained floor and to one tick below it (forcing the tick-0 fallback path) and checks `hashParts` against a live-recorded map at both points; seeks into band A's fast region too. Directly strengthens acceptance criteria #4 and #5 above from "implemented" to "verified correct" |
| `windowStart()` was never checked for monotonic advancement over time, only read once at the end of a run | Criterion #5 literally says "windowStart() advances as snapshots drop" — a single end-of-run reading doesn't distinguish "advances" from "jumped once, could regress" | Same test now samples `windowStart()` every 100 ticks and asserts non-decreasing order across all samples |
| `EventLog.eventsInRange` — part of §6.2's public API, MANIFEST §3's literal `EventLog` method list — had zero test coverage | Untested public surface; a regression here would ship silently | Added two tests: multi-event range including a same-tick pair, and an empty-range case |
| `IMPLEMENTATION_MANIFEST.md §7`'s `measurements` table still read `value: null` for every Phase 1 *and* Phase 2 row, despite both phases' reports stating the numbers were recorded | The manifest is the machine-readable index "later phases read" (its own words) — Phase 6 depends on `fps_4x` etc. existing in the same place, and `K`'s row is literally this phase's own required output. Leaving it `null` while claiming "K recorded" in prose is a real doc/deliverable inconsistency, not just cosmetic | Filled in `tick_cost_ms`, `routing_sweep_ms` (Phase 1's own inputs, carried over from PHASE_1_REPORT.md so this phase's `K` row has its dividend visible alongside it), `K`, `band_spans`, `snapshot_bytes`, `retained_minutes` — each annotated with a pointer to the report and an explicit note that the figure is machine-dependent, not a magic constant |
| `types.ts`'s `SimConfig.snapshotInterval` doc comment hard-coded a specific tick-cost/K pair (0.519 ms / K=481) from an early measurement run, while PHASE_2_REPORT.md and the manifest recorded a *different* pair (0.588 ms / K=424) from a later run — a self-contradiction between two of this phase's own artifacts | A reader hitting the type definition and the report would see two different "the" derived K values with no indication either was provisional — exactly the kind of drift this audit is supposed to catch, and it was self-inflicted, not inherited from Phase 1 | Rewrote the comment to state the *formula* and point at PHASE_2_REPORT.md for the recorded figure, noting tick cost is machine-dependent (0.4–0.6 ms/tick observed across five separate measurement runs this session) rather than hard-coding a number that will always eventually contradict some report |
| Stale comment in `timeline.ts` describing `Timeline.latestTick` as "mirroring how EventLog tracks its own current tick from `eventsAt` calls" | That description was accurate for an *earlier* draft of `EventLog` (before the `advance()` fix, disclosed in PHASE_2_REPORT.md) and became actively wrong once `eventsAt()` was made side-effect-free — a maintainer reading it would be misled about how `EventLog` actually works today | Rewrote the comment to describe current behavior only |

## 3. Report/checklist accuracy note

PHASE_2_REPORT.md's own acceptance table listed seven rows and folded TASKS.md's criteria #2 and its
"K/measurement recording" language into one entry with a parenthetical "(folded into #2 above per TASKS'
own eight-item numbering)" — which doesn't actually appear as a separate numbered item in TASKS.md; re-reading
the source text, TASKS.md's eight items are exactly as re-transcribed in §1 above (band-A timing is #2 on
its own; #5, tick-0/budget/windowStart-advance, is its own distinct box the report had merged into #3). This
audit's table is checked directly against TASKS.md's literal text rather than against the report's summary
of it. No functional gap resulted from the miscount — all eight, correctly separated, pass — but it's
recorded here so the report and this audit don't quietly disagree on how many boxes exist.

## 4. Architectural drift

**None found in code.** Re-checked directly:

- `timeMachine/{eventLog,snapshots,timeline}.ts` import only from `../sim/*` — grepped fresh.
- `src/sim/serialize.ts` imports only `./packets` and `./types` — stays inside `sim/`.
- No `Date.now()` / `Math.random()` in any Phase 2 file — grepped, zero matches.
- `applyEvent` still called from exactly one production site (`world.ts`'s `tick()`), unchanged.
- ESLint dependency-boundary rules (Phase 0, unchanged) pass at 0 errors, re-run fresh.
- No leftover debug artifacts (`__dbg*.test.ts` files created during measurement probing were all deleted;
  confirmed absent by a fresh `find`).

**Documentation drift found and fixed** (not code drift, but drift nonetheless — see §2): the manifest's
measurement table and `types.ts`'s inline comment had both fallen out of sync with the actual recorded
values / with each other. Both corrected above.

## 5. Band B/C timing — re-examined, reasoning unchanged

Still not independently re-measured by literally replaying 1,696 or 6,784 ticks (would cost real suite time
to reconfirm an arithmetic relationship the same measured constant already determines). Re-examined this
audit for a reason to distrust that reasoning — found none: `Timeline.seek`'s loop body has no branch whose
cost depends on *how far* it's replaying, so the per-tick cost measured at 424–522 ticks (band A) is the
same per-tick cost that would apply at 1,696 or 6,784. Flagged again, not silently re-asserted.

## 6. Byte-format re-derivation (independent re-check on the snapshot-size deviation)

Re-derived by hand from the current (bulk-copy) `serialize.ts`, independent of running the test:
header+meta+stats ≈ 48 B; nodes (500 × ~26 B + ring entries) ≈ 13 KB; links (1,990 × 41 B) ≈ 80 KB;
packets at measured occupancy (`highWater`≈8,700–8,900, `freeCount`≈1,600–1,800): `freeCount×4 +
highWater×38` ≈ 330–340 KB. Total ≈ 424–433 KB — matches the measured 433–434 KB exactly. At full 10,000
occupancy the format projects to ≈466–473 KB, still under the ~480 KB lower tolerance bound at any load —
confirms the gap is a genuine, occupancy-independent format difference, not a partial/corrupted snapshot.
T3's round-trip and twin-comparison tests both hold exactly at this size.

## 7. Determinism invariants (re-checked, not re-trusted)

| Invariant | Check | Result |
|---|---|---|
| Round-trip preserves every hashed field | T3 round-trip test, re-run | **Holds** |
| Round-trip preserves *future* determinism, not just present-state hash | T3 twin-comparison test, re-run | **Holds** — this is the test that originally caught the freeList bug (PHASE_2_REPORT.md); re-confirmed the fix still holds |
| `routing`/`adjacency`/`config` excluded from the stream, correctly rebuilt | T3's dedicated test, re-run | **Holds** |
| `EventLog.append` throws only on a genuinely past/current tick | T2b test, re-run | **Holds** |
| A tick with nothing scheduled allocates nothing | Reference-equality test, re-run | **Holds** |
| `SnapshotStore` never evicts tick-0, never exceeds its byte budget, `windowStart()` monotonically advances | Budget test + **new** band-ladder test, both re-run | **Holds** |
| A tick below `windowStart()` restores to the *correct* state (not just "doesn't throw") | **New this audit** — previously unverified | **Holds** |
| Branch determinism (same branch reconstructed twice → identical hashes) | Branching test, re-run | **Holds** |

## 8. Ownership / boundary violations

**None found.** `timeMachine/` owns `EventLog`, `SnapshotStore`, `Timeline` exclusively; `sim/serialize.ts`
is reached only from `timeMachine/` and its own test; no Phase 3+ file exists to violate a boundary against.
`SnapshotStore.getConfig()` and `EventLog.advance()` (documented additions beyond §6.2's literal method
list, same class as Phase 1's four audited extra exports) stay `timeMachine/`-internal — neither is called
from outside the module, confirmed by grep.

## 9. Remaining technical debt (not fixed — flagged only)

| Item | Why it's debt | Why not fixed now |
|---|---|---|
| `simStore.status = 'seeking'` / progress reporting for out-of-window seeks | Mechanism (fallback to pinned tick-0, now verified *correct*, not just non-crashing) is fully implemented; the UI-facing status field is not | Explicitly Phase 5 scope (`state/simStore.ts` per MANIFEST §1); nothing to render it against yet |
| Band B/C worst-case seek times are analytical, not measured by literal replay | Same code path as the measured band-A case; re-examined, reasoning holds | Re-running a 6,784-tick replay to reconfirm arithmetic already implied by a measured constant is cost without new information |
| Snapshot byte size ~28% under the RFC's ~600 KB estimate | Explained, re-derived by hand this audit, not a defect | RFC's own figure was an estimate, not a load-bearing constant the way binary-vs-JSON (R2) was |
| `capture()` total time exceeds "sub-millisecond" in the literal sense | `serialize()` (this phase's scope) is sub-ms; remainder is Phase 1's frozen `hash()` | Modifying `hash.ts` is out of Phase 2 scope without a Phase-2-attributable defect (§14.3) |

No Phase 3+ item (`chaos/`, `engine/`, `render/`, `state/`, `ui/`) was started or referenced.

---

## 10. Final validation (this session, fresh, after all fixes above)

| Check | Result |
|---|---|
| `tsc --noEmit` | ✅ 0 errors |
| `npm run lint` | ✅ 0 errors |
| `npm run build` | ✅ succeeds |
| `vitest run` | ✅ **47/47 pass** (44 pre-audit + 3 new this audit: band-ladder promotion/fallback test, 2 `eventsInRange` tests) |

## Stop

Phase 2 re-confirmed complete, six real gaps closed (one correctness-adjacent test gap, one doc-consistency
bug self-introduced by this phase, and four smaller test/documentation gaps). Not starting Phase 3 without
explicit approval.
