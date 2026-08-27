# PHASE 3 REPORT — Chaos Engine

**Status:** Complete. Awaiting approval to start Phase 4.

## Summary

Implemented the Chaos Engine per IMPLEMENTATION_SPEC_FINAL.md §7 / TASKS.md Phase 3: a pure failure-event
vocabulary, three seeded scenarios, the emergent overload-cascade rule (in `sim/`, not `chaos/`), and a
read-only `IncidentDetector`. Still headless — no `engine/`, `render/`, `state/`, or `ui/` exists yet.

## Startup validation performed

- Read Phase 3 requirements from TASKS.md and acceptance criteria from IMPLEMENTATION_SPEC_FINAL.md §7,
  §10 (T7/T8), §12.3.
- Verified Phase 1+2 dependencies: re-ran the full suite fresh before touching anything — **47/47 passed**,
  matching PHASE_2_AUDIT.md's own final count. `tsc --noEmit`, `npm run lint`, `npm run build` all clean.
- Verified repository state against IMPLEMENTATION_MANIFEST.md §1: exactly the files phases 0–2 list existed
  (`sim/`, `timeMachine/`), no Phase 3+ file (`chaos/`, `engine/`, `render/`, `state/`, `ui/`) present.
- No dependency mismatch found — proceeded to implementation.

## A required Phase-1/2 modification, and why it was in scope

The overload cascade rule (§7.3) needs a per-link "how many consecutive ticks has this link been over
threshold" counter that survives across ticks and must replay identically. `SimLink` (Phase 1, `types.ts`)
had no such field, so **`SimLink.overloadTicks: number`** was added — a real, mutable piece of simulation
state, not derived. This is in scope under the mission's "modify previous phases only if required by a
Phase 3 acceptance criterion" rule: the cascade rule (§7.3) is Phase 3's own acceptance criterion, and a
counter that isn't part of `World`/hashed/serialized would silently desync live and replayed cascades —
exactly the class of bug §4.9's `rngState` rationale warns about. Consequences, all mechanical:

- [types.ts](src/sim/types.ts) — new `SimLink.overloadTicks` field.
- [graph.ts](src/sim/graph.ts) — initializes it to `0` at topology generation.
- [hash.ts](src/sim/hash.ts) — `hashLinks` now includes it (§5.1 coverage: "every link's ... counters").
- [serialize.ts](src/sim/serialize.ts) — new `i32` column; `FORMAT_VERSION` bumped 1→2 (the version+field-count
  header exists precisely to reject a stale layout rather than silently misdecode it, §6.2).
- 12 hand-built `SimLink` object literals across `routing.test.ts` and `packets.test.ts` (Phase 1 tests that
  construct links directly) needed the new required field added — mechanical, no test logic changed.

No other Phase 1/2 file touched. `sim/world.ts`, `sim/routing.ts`, `sim/traffic.ts`, `timeMachine/*` are untouched.

## Files created (per IMPLEMENTATION_MANIFEST.md §1, phase: 3)

```
src/chaos/
├── chaosEvents.ts      # pure constructors — nodeFail, nodeRecover, linkDown, linkUp,
│                       # linkDegrade, trafficBurst, regionOutage (§7.2)
├── scenarios.ts        # random-chaos, cascade-primer, rush-hour — each its own PRNG instance
├── incidents.ts        # IncidentDetector — onTick, reset, incidents (§7.2)
├── chaos.test.ts       # T7 + scenario acceptance checks
└── incidents.test.ts   # T8
```

## Files modified

`sim/types.ts`, `sim/graph.ts`, `sim/hash.ts`, `sim/serialize.ts` (see above), plus the cascade rule itself
in [packets.ts](src/sim/packets.ts) (tick step 6, per §7.3's explicit placement — "simulation physics, lives
in `sim/`, never in `chaos/`"), and the two Phase-1 test files' hand-built link literals.

## Design decisions worth recording

- **`applyCascadeRule` is folded into the existing per-link EMA-update loop** in `stepPackets` (one pass,
  not two) rather than a separate loop after it — §5.2 step 6 describes util-update-and-cascade as one
  step, and the rule only needs a link's just-updated `utilAB`/`utilBA`, so there's no ordering reason to
  separate them. Not exported beyond the module (same non-public-surface pattern as `dropInFlight`), except
  its three tuning constants (`CASCADE_UTIL_THRESHOLD`, `CASCADE_SUSTAIN_TICKS`, `CASCADE_DEGRADE_FACTOR`),
  exported so T7's timing assertion reads the live constant rather than re-hardcoding `M` — a future tuning
  change can't silently desync the test.
- **`CASCADE_SUSTAIN_TICKS = 20`.** Chosen for a generous margin per the RFC's own Phase 3 Risks note
  ("too-sensitive thresholds melt the whole network every run, too-dull ones never cascade... generous
  margins so tuning doesn't churn tests"). T7 verifies the exact-M-ticks contract directly against a
  controlled saturated link, so the number itself is free to be retuned later without touching the test's
  logic — only its expected offset, which is computed from the constant, not restated.
- **`chaos/scenarios.ts` never touches `World` or `sim/rng.ts`.** A scenario's public signature is
  `generate(config, seed): SimEvent[]` (§7.2) — no `World` parameter — so it structurally cannot perturb
  `world.rngState`; the acceptance criterion is true by construction, not by discipline. A local
  `mulberry32` closure (duplicated from `sim/rng.ts`'s algorithm, deliberately not its `rngNext` — that
  function requires a `World` to mutate) is the scenario's own PRNG instance per §7.1.
- **The three named scenarios only emit node-scoped events** (`node:fail/recover`, `traffic:burst` by
  `srcRegion`), never `link:*`. A scenario receives `SimConfig`, not a `World`, so it has no access to the
  generated topology's actual link ids/count (link structure is nondeterministic in *shape*, though
  deterministic in *content* for a given seed — it depends on `nodeCount`/`topology` in ways a scenario
  author shouldn't have to re-derive). `regionOutage` is the one constructor that legitimately needs live
  topology (a BFS over `world.adjacency`) and is exposed directly for callers holding a `World`, not wrapped
  into a named `Scenario`.
- **`cascade-primer`'s reliability comes from magnitude, not luck.** It fails ~4% of nodes and bursts ~60%
  of the network at a 12× multiplier for 500 ticks — deterministic large-scale load that saturates *some*
  link on essentially any topology the seed produces, rather than trying to target specific high-degree
  nodes it has no visibility into. Verified across 10 arbitrary seeds during development (not committed as
  a test — one seed is the existing convention across Phase 1/2's own determinism tests); all 10 produced a
  `cascade` incident within 1,000 ticks. The committed test uses one representative seed.
- **`IncidentDetector`'s cascade-merge mechanism** tracks currently-open primitive incidents in a flat list
  and, on a new primitive opening within `CORRELATION_WINDOW` (50 ticks) of another still-open primitive's
  *start*, builds one `cascade` Incident absorbing both — using an indirection layer (`Handle`, `{incident}`)
  so an already-stored per-subject tracker can be redirected to the shared cascade object in place. Without
  that redirection, a subject absorbed into a cascade would still close against its own now-unpublished
  standalone incident, and the cascade would never reach `endTick`. This is the one non-obvious piece of
  this phase's logic; documented inline in `incidents.ts` at the point it matters.
- **`IncidentDetector` has three blunt rules, per §7.1/§12.3 Risks — no anomaly detection.** Node/link
  outage (status transition away from `'up'`), sustained per-direction utilization above 0.9 for 10 ticks
  (the detector's own threshold — independent of the sim's own 0.95/`M`-tick cascade rule; two different
  concerns, two different constants), and a drop-rate spike (≥5 drops in one tick, network-wide, no single
  subject). `Incident.id = hashTriple(startTick, kindOrdinal, primarySubjectId)` — `hashTriple` added as a
  small exported helper in `sim/hash.ts` (reusing the existing FNV mixing there rather than duplicating it
  in `chaos/`, since `chaos/` may import `sim/`) — never a counter, so ids survive `reset()` + replay.
- **T8's replay-parity test does not import `timeMachine/`.** `chaos/` may import `sim/` only — lint-enforced
  file-glob-wide, including test files, confirmed by deliberately trying the direct `Timeline`/`EventLog`
  approach first and hitting three `no-restricted-imports` errors. `Timeline.seek(t, observer)` is
  mechanically "deserialize the nearest snapshot, then `tick()` forward to `t` calling `observer` each time"
  (§6.3); replaying the identical event schedule from a fresh `createWorld(config)` of the same seed, calling
  `detector.onTick` each tick, is that same operation with the nearest snapshot being the pinned tick-0 one —
  exercising the exact property T8 requires (reset + re-walking the tick sequence reproduces an identical
  incident list, ids included) without the boundary violation. The specific integration of
  `detector.reset()`/`onTick` as `Timeline`'s literal `ReplayObserver` argument is `engine/`'s wiring per
  §7.4 ("wired at the controller, not inside `timeMachine/`") — `SimController`, Phase 4; nothing headless
  is missing by testing it this way instead.

## Commands executed

| Check | Command | Result |
|---|---|---|
| Typecheck | `tsc --noEmit` | ✅ pass, 0 errors |
| Lint | `npm run lint` | ✅ pass, 0 errors |
| Build | `npm run build` | ✅ pass |
| Tests | `vitest run` | ✅ **63/63 pass** across 7 files |

Per-file: `world.test.ts` 11, `routing.test.ts` 11, `packets.test.ts` 9 (Phase 1) + `serialize.test.ts` 6,
`timeline.test.ts` 10 (Phase 2) + `chaos.test.ts` 11, `incidents.test.ts` 5 (Phase 3, new) → **63 total**.
Phase 2's own audited count was 47; this phase adds the remaining 16 across two new files.

## Acceptance checklist (TASKS.md Phase 3 — all four)

| # | Criterion | Status |
|---|---|---|
| 1 | T7 and T8 pass | ✅ Pass — 11 + 5 = 16 test cases across both files, all green |
| 2 | `cascade-primer` reliably produces a cascade incident; `random-chaos` with a fixed seed produces an identical event list every run | ✅ Pass — see scenario tests in `chaos.test.ts`; reliability additionally spot-checked across 10 seeds during development (see Design decisions) |
| 3 | Detector opens/closes incidents at expected ticks on a scripted sequence; correlated failures within the window merge into one `cascade` | ✅ Pass — `incidents.test.ts`'s scripted open/close and correlation tests |
| 4 | Scenario generation does not perturb `world.rngState` — a run with a scenario loaded but no events fired hashes identically to one without | ✅ Pass — true by construction (scenarios take `SimConfig`, never `World`) and directly asserted for all three named scenarios |

## Definition of Done

Two required test suites (T7, T8) green — 16 test cases across `chaos.test.ts` (11, including all seven
vocabulary constructors, the exact-tick-M cascade timing, a hash-verified ≥2-deep crafted-topology cascade,
and the three scenario acceptance checks) and `incidents.test.ts` (5, including scripted open/close,
correlated-merge and non-merge, and replay parity with id values). Cascade constants
(`CASCADE_UTIL_THRESHOLD`, `CASCADE_SUSTAIN_TICKS`, `CASCADE_DEGRADE_FACTOR`) are named, in one block, in
`packets.ts`, with T7's timing assertion reading the live constant so tuning doesn't churn the test. No
Phase 4+ file (`engine/`, `render/`, `state/`, `ui/`) was created or referenced.

## Stop

Phase 3 complete. Not starting Phase 4 without explicit approval.
