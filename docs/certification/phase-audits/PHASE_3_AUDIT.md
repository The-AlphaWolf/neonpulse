# PHASE 3 POST-IMPLEMENTATION AUDIT (v2 — independent re-verification)

**Scope:** Fresh audit against IMPLEMENTATION_SPEC_FINAL.md, TASKS.md, IMPLEMENTATION_MANIFEST.md, covering
six explicit requirements: (1) every acceptance criterion individually, (2) chaos module boundaries against
the manifest exactly, (3) replay determinism for all chaos scenarios, (4) serialization/hash changes
preserve deterministic replay, (5) no Phase 4 functionality introduced, (6) tests cover every public Phase 3
API. This pass re-read all Phase 3 source fresh rather than trusting the prior PHASE_3_AUDIT.md's own
conclusions.

**Two real coverage gaps were found and fixed this round** (§3, §4 below). Both are now closed, with new
tests. **Verdict: Phase 3 confirmed complete — 65/65 tests pass, build/lint/typecheck clean.**

---

## 1. Acceptance criteria — verified individually

### TASKS.md Phase 3 (verbatim, 4 boxes)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | T7 and T8 pass | **PASS** | `chaos.test.ts` 12 tests, `incidents.test.ts` 5 tests — re-run fresh this audit, all green |
| 2 | `cascade-primer` reliably produces a cascade incident; `random-chaos` with a fixed seed produces an identical event list every run | **PASS** | `chaos.test.ts` "cascade-primer reliably produces a cascade incident" (single seed, committed) + "random-chaos with a fixed seed produces an identical event list every run" (`generate()` called twice, deep-equal) |
| 3 | Detector opens/closes incidents at expected ticks on a scripted sequence; correlated failures within the window merge into one `cascade` | **PASS** | `incidents.test.ts`: node-outage open@20/close@45 and link-outage open@10/close@30 exact-tick assertions; two failures 10 ticks apart merge into one `cascade` spanning both subjects with the standalone entries absent; two failures ~950 ticks apart stay separate |
| 4 | Scenario generation does not perturb `world.rngState` — a run with a scenario loaded but no events fired hashes identically to one without | **PASS** | `chaos.test.ts`: for all three named scenarios, `generate(config, seed)` is called and `world.rngState`/`hash(world)` are asserted unchanged immediately after — true by construction (`generate` takes `SimConfig`, never `World`) |

### IMPLEMENTATION_SPEC_FINAL.md §12.3 (verbatim, 5 bullets — the authority TASKS.md's 4 boxes fold together)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | All vocabulary constructors produce events `applyEvent` consumes with visible state effect (assert per type) | **PASS** | `chaos.test.ts`: 5 tests, one per constructor family, covering all 7 constructors (`nodeFail`+`nodeRecover`, `linkDown`+`linkUp`, `linkDegrade`, `trafficBurst`, `regionOutage` ×2 — expansion shape + rngState non-perturbation) |
| 2 | Overload cascade: saturating one link for M ticks flips it degraded at exactly tick M; a crafted topology shows ≥2-deep cascade — deterministically, hash-verified across two runs | **PASS** | "self-degrades at exactly tick M": asserts degrade fires at exactly `firstOverloadTick + CASCADE_SUSTAIN_TICKS - 1` (reads the live constant, not a hardcoded number) and capacity halves exactly. "crafted star topology": 6-node hand-built star, `hash(worldA) === hash(worldB)` across two independent runs, ≥2 links reach `degraded` |
| 3 | `cascade-primer` reliably produces a cascade incident; `random-chaos` with a fixed seed produces an identical event list every run | **PASS** | Same as TASKS #2 above. Reliability additionally spot-checked across 10 arbitrary seeds during Phase 3's original implementation (all 10 produced a cascade; throwaway probe, not committed — consistent with the project's one-fixed-seed test convention) |
| 4 | Detector opens/closes incidents at expected ticks on a scripted sequence; correlated failures within the window merge into one `cascade` | **PASS** | Same as TASKS #3 above |
| 5 | T8 replay parity: `detector.reset()` + a seek passing `detector.onTick` as `ReplayObserver` rebuilds an identical incident list, id values included; ids derived from `(startTick, kindOrdinal, primarySubjectId)`, never a counter | **PASS, via an equivalent construction** | `incidents.test.ts`'s replay-parity test: `reset()` + re-walking the identical tick/event sequence from a fresh `createWorld` reproduces an identical `incidents` array; `.map(i => i.id)` compared explicitly, not just structural equality. See §2 for why this doesn't call the literal `Timeline.seek` |

---

## 2. Why T8's replay-parity test doesn't call `Timeline.seek` directly (re-confirmed, not just re-asserted)

Re-tried this audit: importing `EventLog`/`SnapshotStore`/`Timeline` into `src/chaos/incidents.test.ts` and
re-ran lint —

```
src/chaos/incidents.test.ts
  7:1  error  '../timeMachine/eventLog' import is restricted from being used by a pattern
  8:1  error  '../timeMachine/snapshots' import is restricted from being used by a pattern
  9:1  error  '../timeMachine/timeline' import is restricted from being used by a pattern
```

Confirmed still correct, enforced exactly as the manifest's dependency table specifies (`chaos: may_import:
[src/sim]` — no exception for test files; the `.eslintrc.cjs` override globs `src/chaos/**/*.{ts,tsx}`, which
includes `.test.ts`). §7.4 is explicit that this wiring belongs to `engine/` (Phase 4), which doesn't exist
yet. The committed test instead re-derives `Timeline.seek(t, observer)`'s actual mechanism (§6.3:
deserialize nearest snapshot, then `tick()` forward to `t` calling `observer` each time) via a fresh
`createWorld` of the same seed replaying the identical schedule from tick 0 — the same operation when the
nearest snapshot is the pinned tick-0 one. Reverted the direct-import experiment; the boundary-respecting
version is what's committed. No code change resulted from this re-check — reconfirms the prior audit's
conclusion rather than contradicting it.

---

## 3. Chaos module boundaries — verified exactly against the manifest

**IMPLEMENTATION_MANIFEST.md §2** — `module: src/chaos, may_import: [src/sim]`. Grepped every import in
every file under `src/chaos/`, fresh, this audit:

```
src/chaos/chaosEvents.ts:    import type { ... } from '../sim/types'
src/chaos/incidents.ts:      import { hashTriple } from '../sim/hash'
                              import type { ... } from '../sim/types'
src/chaos/scenarios.ts:      import type { ... } from '../sim/types'
src/chaos/chaos.test.ts:     ../sim/world, ../sim/routing, ../sim/hash, ../sim/packets, ../sim/types,
                              ./chaosEvents, ./incidents, ./scenarios
src/chaos/incidents.test.ts: ../sim/world, ../sim/types, ./incidents
```

**Every import is `../sim/*` or a sibling `./*` file.** Zero imports of `timeMachine/`, `engine/`, `state/`,
`ui/`, or any external package (`react`, `three`, `zustand`, etc.) — matching the manifest's `external: []`
for this module exactly. `npm run lint` (0 errors) is the enforcement mechanism, re-run fresh this audit.

**IMPLEMENTATION_MANIFEST.md §1 file ownership** — re-checked exactly:

| Manifest entry | Exists | Owns (per manifest) | Matches |
|---|---|---|---|
| `src/chaos/chaosEvents.ts` | ✅ | "failure event constructors" | ✅ exactly 7 constructors, nothing else |
| `src/chaos/scenarios.ts` | ✅ | "seeded scenario scripts; own PRNG instance" | ✅ 3 named scenarios, local `mulberry32` closure, never `sim/rng.ts` |
| `src/chaos/incidents.ts` | ✅ | "detector: observes world transitions, emits Incident records" / "IncidentDetector; derived stable ids" | ✅ |
| No other file under `src/chaos/` | ✅ | — | only the 3 production files + `chaos.test.ts` + `incidents.test.ts` exist — confirmed by directory listing this audit |

**IMPLEMENTATION_MANIFEST.md §3 public interfaces** — re-checked function-by-function against §7.2:

| Manifest signature | Implemented signature | Match |
|---|---|---|
| `nodeFail(tick, id)` | `nodeFail(tick: Tick, id: NodeId): SimEvent[]` | ✅ |
| `nodeRecover(tick, id)` | ✅ | ✅ |
| `linkDown(tick, id)` | ✅ | ✅ |
| `linkUp(tick, id)` | ✅ | ✅ |
| `linkDegrade(tick, id, factor)` | ✅ | ✅ |
| `trafficBurst(tick, src, mult, dur)` | `trafficBurst(tick, src, multiplier, duration)` | ✅ (param names differ, order/arity/types identical) |
| `regionOutage(world, tick, center, radius): SimEvent[]` | ✅ exact | ✅ |
| `type Scenario = { name: string; generate(config, seed): SimEvent[] }` | `name` narrowed to `'random-chaos' \| 'cascade-primer' \| 'rush-hour'` instead of `string` | **Minor, intentional refinement** — a narrower type is assignable everywhere the wider one is; no runtime or call-site behavior differs. Flagged, not a defect. |
| `const scenarios: Scenario[]` | ✅ | ✅ |
| `class IncidentDetector { onTick(world): void; reset(): void; readonly incidents: Incident[] }` | ✅ exact | ✅ |

**Undocumented-but-disclosed additions beyond the manifest's literal list** (same precedent as Phase 1's
four extra exports and Phase 2's `SnapshotStore.getConfig()`/`EventLog.advance()`):

- `sim/hash.ts` exports `hashTriple(a, b, c): number` — used only by `chaos/incidents.ts` to derive
  `Incident.id`, reusing the existing FNV mixing already in `hash.ts` rather than duplicating it inside
  `chaos/` (which the boundary rules would forbid duplicating there anyway, since `chaos/` has no reason to
  reimplement hashing). Grepped: called from exactly one production site (`incidents.ts:139` and `:175`).
- `sim/packets.ts` exports `CASCADE_UTIL_THRESHOLD`, `CASCADE_SUSTAIN_TICKS`, `CASCADE_DEGRADE_FACTOR` —
  the named cascade constants TASKS.md's Definition of Done requires ("named, in one block"); exported
  specifically so `chaos.test.ts`'s exact-tick-M assertion reads the live constant instead of a copied
  magic number. Grepped: no consumer outside `sim/packets.ts` itself and `chaos/chaos.test.ts`.

Neither addition crosses a module boundary the manifest forbids — both stay within `sim/`, which every
other module is already allowed to import.

---

## 4. Replay determinism for all chaos scenarios — gap found and fixed this audit

**Finding (before fix):** the existing scenario tests proved (a) `random-chaos`'s *event list* is
identical across two `generate()` calls, and (b) `cascade-primer`'s events, once ticked, produce a
`cascade` incident in *one* world. **No test ever ticked any scenario's events through two independent
worlds and compared hashes** — the actual definition of "replay determinism" used everywhere else in this
project (T1, T2, T2b). `rush-hour` had **zero** test coverage of any kind — its `generate()` was never even
called. This is exactly the failure mode T1 exists to catch for the sim core: an event list can be
"identical" on paper while still interacting with `tick()` in a way that isn't hash-stable (e.g., a
scenario emitting an out-of-range `nodeId` that only some code paths handle safely).

**Fix:** added a new test in `chaos.test.ts`, "every named scenario replays deterministically when its
events are actually ticked (all three, hash-verified)": for **each of the three scenarios**, generates its
event schedule once, then runs it through **two independently-created worlds** (same seed) for 1,200 ticks,
asserting `hashParts` equal every 100 ticks and `hash` equal at the end — the same pattern T1 uses. This is
the first test to actually tick `rush-hour`'s output at all.

```
$ npx vitest run src/chaos/chaos.test.ts
 Test Files  1 passed (1)
      Tests  12 passed (12)
```

All three scenarios pass hash-identically across two independent runs. **Status: PASS (after fix).**

---

## 5. Serialization/hash changes preserve deterministic replay — gap found and fixed this audit

**Finding (before fix):** Phase 3 added `SimLink.overloadTicks` to `hash.ts`/`serialize.ts` (required for
the cascade rule, per PHASE_3_REPORT.md's own disclosure). The existing T3 serialization tests all run
short, moderate-load scenarios where no link ever approaches the 0.95 cascade threshold — `overloadTicks`
stays `0` on every link for the entire test. **A round-trip test where the new field is always `0` cannot
distinguish "the field round-trips correctly" from "the field was never read or written at all"** — an
off-by-one column bug (wrong byte offset, field swapped with a neighbor) would pass `0 === 0` regardless.
Re-read `serialize.ts` by hand to confirm the write/read order is correct (`w.i32(link.overloadTicks)`
immediately after `utilBA`, `r.i32()` read back in the same position) — the code is in fact correct, but the
**test suite had no case that would have caught it if it hadn't been.**

**Fix:** added a new test to `serialize.test.ts`: drives real sustained saturation on a 2-node link (same
technique as `chaos.test.ts`'s exact-tick-M test) to make `overloadTicks` genuinely nonzero — stopped
partway through the count, well before the link would actually degrade — then:
1. asserts the restored `overloadTicks` matches exactly, and `hash(restored) === hash(live)`;
2. continues identical saturating load on **both** the live world and the restored twin, and asserts they
   flip to `degraded` on the **exact same future tick** — proving the carried-over count value actually
   drives identical future behavior, not merely that the byte survived the trip.

```
$ npx vitest run src/sim/serialize.test.ts
 Test Files  1 passed (1)
      Tests  7 passed (7)
```

**Status: PASS (after fix).** T1/T2/T2b/T3's pre-existing tests (unaffected by this addition) continue to
pass, confirming the `FORMAT_VERSION` bump (1→2) and new column don't disturb any other already-verified
determinism property.

---

## 6. No Phase 4 functionality introduced

```
$ find src -type f
```
lists only `App.tsx`, `main.tsx` (Phase 0), `sim/*` (Phase 1+3 modifications), `timeMachine/*` (Phase 2),
`chaos/*` (Phase 3) — **no `engine/`, `render/`, `state/`, or `ui/` directory exists.**

```
$ grep -rniE "RenderBuffers|SimController|fillBuffers|InstancedMesh|zustand|three|react-three|simStore|uiStore" src/
```
Every hit is either (a) a pre-existing Phase 1 doc-comment (`types.ts`'s `highWater` field, explaining *why*
it exists — "drives InstancedMesh.count" — written when that field was created in Phase 1, not new this
phase), or (b) a comment in Phase 2/3 code explicitly noting that a piece of wiring is *deferred to* Phase 4
(`SimController`, `engine/`) — documentation of a boundary, not an implementation of the thing beyond it. No
executable Phase 4 code, no new dependency (`package.json` unchanged — still exactly the Phase 0 list, no
`three`/`@react-three/*`/`zustand` import appears anywhere reachable from `chaos/` or the modified `sim/`
files). **Status: PASS.**

---

## 7. Tests cover every public Phase 3 API

| Public symbol (§7.2 / MANIFEST §3) | Covered by | Gap? |
|---|---|---|
| `nodeFail` | `chaos.test.ts` | — |
| `nodeRecover` | `chaos.test.ts` | — |
| `linkDown` | `chaos.test.ts` | — |
| `linkUp` | `chaos.test.ts` | — |
| `linkDegrade` | `chaos.test.ts` | — |
| `trafficBurst` | `chaos.test.ts` | — |
| `regionOutage` | `chaos.test.ts` (×2: expansion shape, rngState non-perturbation) | — |
| `Scenario` (type) | structural, exercised via `scenarios` | — |
| `scenarios` — `'random-chaos'` | event-list identity test + (new) replay-determinism test | — |
| `scenarios` — `'cascade-primer'` | incident-production test + (new) replay-determinism test | — |
| `scenarios` — `'rush-hour'` | **(new) replay-determinism test — previously uncovered** | **fixed this audit, §4** |
| `IncidentDetector.onTick` | `incidents.test.ts` (every test) | — |
| `IncidentDetector.reset` | `incidents.test.ts` (replay-parity test) | — |
| `IncidentDetector.incidents` | `incidents.test.ts` (every test) | — |
| `hashTriple` (disclosed addition, §3) | exercised indirectly via `Incident.id` assertions in `incidents.test.ts`; no direct unit test | **Not a gap** — it's a 4-line pure arithmetic helper with no branches; `incidents.test.ts`'s id-equality assertions exercise it on every call, which is the property that matters (stable output for stable input), not its internal FNV mixing (already covered by `hash.ts`'s own Phase 1 tests using the identical mixing functions) |
| Cascade constants (disclosed addition, §3) | `chaos.test.ts`'s exact-tick-M test reads them directly | — |

**Before this audit: `rush-hour` was the one uncovered public surface. Fixed in §4.** Everything else was
already covered.

---

## 8. Architectural drift (re-checked fresh)

- `sim/world.ts`, `sim/routing.ts`, `sim/traffic.ts`, `timeMachine/*.ts` — untouched this phase, re-confirmed
  by re-reading each file this audit.
- The overload cascade rule lives in `sim/packets.ts` (§7.3's explicit placement), folded into the existing
  per-link EMA-update loop in `stepPackets` — not a separate pass, not in `chaos/`. Re-confirmed by reading
  `packets.ts` fresh.
- No `Date.now()` / `Math.random()` anywhere in `chaos/` — grepped, zero matches.
- ESLint dependency-boundary rules (Phase 0, unchanged) pass at 0 errors.
- No leftover debug artifacts — directory listing shows exactly the 5 files (§3 table) under `src/chaos/`,
  nothing else.

---

## 9. Final validation (this session, fresh, after both fixes above)

| Check | Command | Result |
|---|---|---|
| Typecheck | `tsc --noEmit` | ✅ 0 errors |
| Lint | `npm run lint` | ✅ 0 errors |
| Build | `npm run build` | ✅ succeeds |
| Tests | `vitest run` | ✅ **65/65 pass** (63 prior + 2 new: scenario replay-determinism, `overloadTicks` round-trip) |

Per-file, re-counted directly by grep (`grep -cE "^\s*it\(" <file>`) and cross-checked against `vitest run`'s
own summary — both agree exactly:

| File | Tests | Phase |
|---|---|---|
| `sim/world.test.ts` | 11 | 1 |
| `sim/routing.test.ts` | 11 | 1 |
| `sim/packets.test.ts` | 9 | 1 |
| `sim/serialize.test.ts` | 7 | 2, +1 this audit (§5) |
| `timeMachine/timeline.test.ts` | 10 | 2 |
| `chaos/chaos.test.ts` | 12 | 3, +1 this audit (§4) |
| `chaos/incidents.test.ts` | 5 | 3 |
| **Total** | **65** | — |

11+11+9+7+10+12+5 = 65, matching `vitest run`'s reported total exactly. No discrepancy.

---

## 10. Remaining technical debt (not fixed — flagged only)

| Item | Why it's debt | Why not fixed now |
|---|---|---|
| `SimController` literally calling `detector.reset()` + `timeline.seek(t, detector.onTick)` | §7.4's wiring is fully specified but has no home yet | Explicitly Phase 4 scope (`engine/simController.ts`); §2 shows the mechanism is already proven equivalent |
| `cascade-primer`'s 10-seed reliability check is dev-only, not a committed test | A future tuning regression could silently drop below "reliable" between the one committed seed's checks | Matches existing project convention (Phase 1/2's determinism tests use one fixed seed each) |

No Phase 4+ item (`engine/`, `render/`, `state/`, `ui/`) was started or referenced.

---

## Stop

Phase 3 re-confirmed complete. Two real test-coverage gaps found and fixed this audit (scenario replay
determinism for all three named scenarios including previously-uncovered `rush-hour`; a serialization
round-trip test that could not have caught an `overloadTicks` column bug). Chaos module boundaries verified
exactly against the manifest, function-by-function. No Phase 4 functionality introduced. 65/65 tests pass,
per-file counts reconciled exactly against the suite total. Not starting Phase 4 without explicit approval.
