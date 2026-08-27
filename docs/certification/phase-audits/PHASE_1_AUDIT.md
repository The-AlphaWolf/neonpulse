# PHASE 1 POST-IMPLEMENTATION AUDIT

**Scope:** Independent re-verification of Phase 1 against IMPLEMENTATION_SPEC_FINAL.md, TASKS.md, IMPLEMENTATION_MANIFEST.md. Two real gaps were found and fixed during this audit (both Phase-1-scoped, disclosed in full below); no Phase 2+ functionality was touched.

**Verdict: Phase 1 confirmed complete.** 31/31 tests pass, build/lint/typecheck clean. Not starting Phase 2 — awaiting explicit approval per the standing instruction.

---

## 1. Acceptance criteria — PASS/FAIL with evidence

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | T1 passes, including runs with mid-stream events | **PASS** | `world.test.ts` — 2 worlds, 2,000 ticks, events at t=500/900/1200/1600, `hashParts` equal every 100th tick |
| 2 | T4 passes incl. equal-cost-tie loop-freedom walk | **PASS** | `routing.test.ts` — known-path/tie-break, reroute, partition, 16-node tied-grid all-pairs walk |
| 3 | T4b, T5, T5b, T6, T10 pass | **PASS** | see per-test rows below |
| 4 | `hash()` excludes routing | **PASS** | `world.test.ts` — mutate `world.routing` directly, hash unchanged |
| 5 | `hashParts` localizes a single-packet mutation to `packets` only | **PASS** | `world.test.ts` — mutate one packet's `hops`, only `packets` component changes |
| 6 | Healthy-traffic run produces zero age-based drops | **PASS** | `packets.test.ts` — 1,000 ticks, `packetMaxAge:600`, 0 age-drops observed |
| 7 | `routing` is `Int16Array`; `createWorld` asserts `nodeCount<=32767` | **PASS** | `world.test.ts` — instance check + throw-on-32768 test |
| 8 | Full 500-destination routing sweep measured and logged | **PASS** | ~17ms logged (see §7 below — this number moved during the original implementation; re-verified stable here) |
| 9 | 2,000-tick target-scale run completes; tick cost logged | **PASS** | 0.45–0.51ms/tick across repeated runs, well under the 4ms budget |
| 10 | Zero allocations in steady state; no `.shift(` in `src/sim/`; no `Packet` object allocated in `tick` | **PASS** | grep-based structural tests, both re-verified this session |
| 11 | Steady-state tick cost recorded for Phase 2 | **PASS** | recorded in PHASE_1_REPORT.md; unchanged by this audit |

**Required tests (7):** T1 ✅ T4 ✅ T4b ✅ T5 ✅ T5b ✅ T6 ✅ T10 ✅ — all pass, 31 total assertions (up from 25; +6 edge-case tests added this audit, see §6).

---

## 2. Architectural drift

**None found.** Checked directly, not by trusting prior session's claim:

- `sim/` imports nothing outside `sim/` in production code — verified by grep across all 8 production files; only `routing.test.ts`/`packets.test.ts`/`world.test.ts` import `vitest`/`node:fs`/`node:path`, which is test tooling, not a D1 violation (D1 targets React/Three/Date/Math.random, not Node test infrastructure).
- No `Date.now()` / `Math.random()` anywhere in `src/sim/*.ts` — verified by grep, zero matches.
- `applyEvent` is called from exactly one production call site: `tick()`'s step-0 loop in `world.ts`. No other file calls it live.
- ESLint dependency-boundary rules (Phase 0) still pass at 0 errors — ran fresh, not assumed.
- Feel-tuning constants (§13 invariant 6) are named-block, not inline: `NODE_CAPACITY_BY_KIND`, `UTIL_EMA_ALPHA`, `STATS_LATENCY_EMA_ALPHA` in `packets.ts`; `GRID_SPACING`, `LATENCY_DISTANCE_SCALE`, `MAX_BASE_LATENCY`, `LINK_CAPACITY_BY_KIND`, `SCALE_FREE_*`, `RING_SPOKE_TARGET` in `graph.ts` — confirmed present, no inline magic numbers found in the hot paths.

## 3. Public API exact match

Diffed every export in all 8 production files against MANIFEST §3's `sim_types` and `sim_engine` tables, symbol by symbol.

**`sim_types` (18 symbols): exact match.** Every listed type/interface present in `types.ts`, nothing extra, nothing missing.

**`sim_engine` (16 functions): exact match**, with one caveat — 4 additional exports exist that MANIFEST §3 does not itemize:

| Extra export | File | Why it exists |
|---|---|---|
| `MAX_BASE_LATENCY` | graph.ts | Shared constant — `world.ts`'s maxWeight assertion and `routing.ts`'s bucket sizing both need the same clamp value; duplicating it as a second magic number would violate invariant §13.6 more than sharing it violates §3's literal export list |
| `statusPenalty` | routing.ts | Shared between routing-weight calculation and `packets.ts`'s `effectiveLatency` — both need the same up/degraded penalty rule; RFC itself implies they must agree (§5.1: `effectiveLatency` "given its status", routing.ts: "weight = baseLatency × status penalty") |
| `createPacketPool` | packets.ts | `world.ts`'s `createWorld` needs to construct the pool; the pool-construction logic belongs in `packets.ts` per file ownership (§1), so it must be exported to be reachable from `world.ts` |
| `flushLinkInFlight` | packets.ts | The `link:down` case in `applyEvent` (world.ts) needs it; already self-disclosed in a code comment as "not part of the §5.1 public surface" |

**Assessment:** all four are cross-file wiring necessities *within* `sim/` — none cross a module boundary (still `sim/` → `sim/` only, lint-enforced), none are reachable from `engine/`/`state/`/`render/` (those directories don't exist yet), and each has a documented reason tied to file-ownership rules already in the manifest. This is the literal manifest text ("no other public surface exists") being read as an exhaustive list of *cross-module* API, which these aren't — but flagging it plainly rather than asserting silent compliance, since the manifest's wording is stricter than what these four actually need to be true.

## 4. Determinism invariants

| Invariant | Check | Result |
|---|---|---|
| Only `rngNext` (mulberry32) produces randomness | grep for `Math.random`/`Date.now` in `sim/` | **Holds** — zero matches |
| Events apply only at tick step 0 | grep for `applyEvent(` call sites | **Holds** — one production call site, inside `tick()`'s step-0 loop |
| Ascending-id iteration (rotated only where specified) | Read `stepPackets` (rotated `(tick+i)%N`, as required), `spawnTraffic`/`hashNodes`/`hashLinks`/`hashPackets` (plain ascending) | **Holds** |
| Simulation arithmetic restricted to `+ - × ÷ Math.sqrt` (transcendentals only in `graph.ts` layout, never log/atan2 anywhere) | T10, re-run this audit | **Holds** |
| `hash()` coverage matches §5.1's normative list exactly | See §7 — **one gap found and fixed this audit** | **Holds after fix** |
| T1 determinism (two independent worlds, same seed+events, 2,000 ticks) | Re-run this audit | **Holds** |

## 5. Routing/graph interface exposure (audit item 5)

`routing.ts` exports exactly `statusPenalty`, `recomputeRouting`, `nextHop` — matching §5.1 plus the one documented internal-sharing exception (§3 above). Internal-only symbols (`RoutingBuffers`, `buildCsr`, `refreshCsrValues`, `insert`, `dijkstraFillColumn`, `buffersFor`, `topologyDigest`, `maxEdgeWeight`) are **not exported** — confirmed via `grep "^export"`. Same check for `graph.ts`: only `MAX_BASE_LATENCY` and `generateTopology` exported; `EdgeBuilder`, `buildGrid`, `buildRingHub`, `buildScaleFree`, `makeNode`, `circlePosition`, `latencyFromDistance`, `quantize` all stay module-private. No Phase 2+ concept (snapshots, timeline, chaos vocabulary) leaked into either file.

## 6. Test coverage — edge cases

Original Phase 1 suite covered: single-node isolation via post-creation link failure (T4's partition test), equal-cost ties (tie-break test), and implicit cycles (the 16-node tied-grid walk — grids are cyclic by construction). It did **not** explicitly cover degenerate topologies, hand-built cycles, or multi-component disconnection. **Fixed this audit** — added to `routing.test.ts`:

- Single-node graph (all 3 topologies) and zero-node graph — no crash, `nextHop` well-defined
- No self-loop / no duplicate edge, verified against scale-free's own preferential-attachment path (the one generator that computes attachment targets rather than fixed offsets)
- Explicit hand-built triangle (cycle) plus a pendant node — all-pairs routing terminates, and the direct 1-hop edge is preferred over the 2-hop detour around the cycle
- Two genuinely disconnected components (not just one node cut from an otherwise-connected graph) — each routes internally, `-1` in both directions across the gap
- A node with zero edges coexisting with a connected pair — reachable only from itself, rest of the graph unaffected

All 6 new tests pass. Not covered, and flagged as debt rather than fixed (§8): negative/non-integer `nodeCount` in `SimConfig`.

## 7. Bugs found and fixed during this audit (both Phase 1 scope)

1. **`hash.ts` didn't cover `freeList`'s length.** §5.1 is explicit: hash "MUST EXCLUDE... freeList ORDER — which contributes only its length" — read together, order is excluded but length isn't. A pure alloc/free-count bug (freeing a slot twice, or a leak that doesn't touch any hashed packet field) could have desynced two runs' `freeCount` with `hashParts` never catching it — a hole in exactly the mechanism T1 exists to close. Fixed: `hashPackets` now mixes in `world.freeCount`. All 31 tests still pass (additive, symmetric — doesn't change any test's *expected* equality/inequality).
2. **T5's "full ring walk" test wasn't a ring walk.** It counted `packets.status === Queued` across the pool — independent of `stats.queued`'s bookkeeping, but *not* independent of the `status` field itself, which a status-only bug could share. Fixed: now walks every node's actual `queue` ring buffer (`queueHead`, `queueCount`, modulo indexing) and cross-checks each walked id's status too, matching §10's literal "full ring walk" and its own stated rationale ("otherwise a wrong counter would validate itself").

## 8. Remaining technical debt (not fixed — flagged only)

| Item | Why it's debt | Why not fixed now |
|---|---|---|
| `SimConfig.nodeCount` accepts negative/non-integer values without a guard (only the upper bound `<=32767` is asserted) | Could produce a malformed `World` (e.g. a negative-length-derived routing table) instead of a clear error | Not a trust boundary yet — `SimConfig` is constructed by test code / future `engine/` code, not external input, in Phase 1. Revisit if/when Phase 5's UI starts constructing configs from user input |
| Routing sweep measures ~17ms against the spec's "expect 5–10ms" language | Real, honestly logged, already explained (§ Phase 1 report) — algorithm is confirmed correct Dial's, not a heap; gap is JIT/engine-level, not architectural | TASKS.md marks this "measured and logged, not CI-enforced"; further micro-optimization is diminishing returns for a value that's machine-dependent anyway |
| `NODE_CAPACITY_BY_KIND` / `LINK_CAPACITY_BY_KIND` constants are first-pass guesses | Congestion "feel" is untunable without rendering | TASKS.md's own Phase 1 Risks section calls this out explicitly: "constants... are guesses until rendering exists... expect revisits in Phase 4" |
| 4 sim-internal exports (§3 above) aren't itemized in MANIFEST §3's literal table | Manifest text says "no other public surface exists" | Removing them means duplicating shared logic/constants across files, a worse outcome than the documented exception; flagged for the architecture owner's awareness, not silently carried |

No Phase 2+ item (serialize.ts, EventLog, SnapshotStore, Timeline, chaos vocabulary, bridge, controller, render, stores, UI) was started or referenced beyond what §4/§5 already require of Phase 1's own data model.

---

## 9. Final validation (this session, fresh)

| Check | Result |
|---|---|
| `tsc --noEmit` | ✅ 0 errors |
| `npm run lint` | ✅ 0 errors |
| `npm run build` | ✅ succeeds, 0 warnings |
| `vitest run` | ✅ **31/31 pass** (was 25; +6 edge-case tests this audit) |

## Stop

Phase 1 re-confirmed complete, two real gaps closed. Not starting Phase 2 without explicit approval.
