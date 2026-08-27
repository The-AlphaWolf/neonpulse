# NEONPULSE — Architecture Certification Report

| Field | Value |
|---|---|
| **Subject** | IMPLEMENTATION_SPEC_FINAL.md (RFC v1.0) |
| **Inputs audited** | IMPLEMENTATION_SPEC_V3.md (v3.1), CHANGELOG_V2.md, CHANGELOG_V3.md |
| **Board** | Architecture Review Board — final certification |
| **Date** | 2026-08-27 |
| **Verdict** | ✅ **PASS** — certified for implementation |
| **Freeze** | 🔒 **ARCHITECTURE FROZEN** at RFC v1.0 (declared §14.1) |

---

## 1. Verdict

**PASS.** Nine blocking defects were found and corrected in place; none required redesign. The architecture, module boundaries, data model, phase structure, and determinism guarantees survive certification unchanged. Decisions D1–D7 stand.

All nine defects were introduced by the v3.1 batch, which applied thirteen deferred items across many sections at once — precisely the failure mode a certification pass exists to catch. Seven were internal contradictions between a newly-applied item and text written for an earlier state of the document. One was a toolchain incompatibility. One was an undefined ownership boundary.

Nothing in the appendix modified the RFC.

---

## 2. Blocking Issues — found and corrected

| # | Defect | Class | Correction |
|---|---|---|---|
| **B1** | `export const enum PacketStatus / DropReason` (§4.4). Vite compiles via esbuild with `isolatedModules`, under which a **cross-file `const enum` does not compile**. §12.0 mandates Vite plus `strict: true`, so the very first import of `PacketStatus` from `types.ts` fails the build | Toolchain — hard build blocker | Replaced with frozen `as const` objects plus derived union types. Same integer erasure, no `const enum` |
| **B2** | `effectiveLatency(world, link, fromNode)` (§5.1, §5.2c) carried a **dead `fromNode` parameter**. Latency is a link property; §7.3 degrades both directions and `baseLatency` is not directional. An implementer would have had to invent directional-latency semantics that exist nowhere else | Undefined behavior | Parameter removed; signature is `effectiveLatency(world, link)`, with the reason stated inline |
| **B3** | §6.3 stated seek cost is bounded by K when `target >= windowStart()`, and §6.6 repeated it. **False under the §6.5 retention ladder** — band B is spaced 4K and band C 16K | Contradiction | Both restated: cost is bounded by the spacing of the band the target falls in |
| **B4** | §12.2 required ≤250 ms seek for any tick `>= windowStart()`, while an adjacent criterion in the same list stated only band A achieves ≤250 ms. §12.5 carried the same conflict | Conflicting acceptance criteria | Both scoped to `fastWindowStart()` (band A). Deep-seek behavior stated separately |
| **B5a** | §6.2 said node and link state MAY remain JSON, but §6.5 ladder arithmetic is sized on ~600 KB **all-binary** snapshots. Choosing the permitted JSON path yields ~920 KB, pushing 96 snapshots to ~88 MB — over the 64 MB budget — and silently invalidating the published 22-minute retention | Contradiction — falsifies a headline number | Binary made mandatory for node and link columns; §14.2 records it as a standing constraint |
| **B5b** | Node ring-queue **serialization order was undefined** while §5.1 hashes queue *contents* rather than backing-array bytes. Two defensible encodings (raw ring vs logical order) produce different post-restore worlds | Undefined behavior on the replay path | Specified: emit head-first in logical order, restore with `queueHead = 0` |
| **B6** | §12.5 requires the Inspector to read packet detail via `readPacket`, but in worker mode the pool lives in the worker and `FromWorker` (§12.6) had **no message carrying packet detail**. Phase 6 would have stranded the Inspector | Missing contract at a module boundary | `inspect` request/response added to both message unions; direct mode answers the same shape synchronously so `Inspector.tsx` is mode-agnostic |
| **B7** | `SimController` **construction and ownership were undefined**: nothing said who creates `EventLog`, `SnapshotStore`, `Timeline`, or `IncidentDetector`, or in what order | Ambiguous module ownership | Constructor documented as sole owner, with a fixed initialization order ending in the pinned tick-0 capture and a double buffer fill |
| **B8** | §6.5 said retention band sizes are named constants without saying **where** | Implementation ambiguity | Located at the top of `timeMachine/snapshots.ts`, with values stated |

**Assessment.** B1 alone would have stopped Phase 1 at the first `npm run build`. B3, B4 and B5a would each have shipped an acceptance criterion that cannot be met. B2, B5b, B6, B7 and B8 would each have forced an implementer to make an architectural decision — which is exactly what this specification exists to prevent.

---

## 3. Audit Findings by Area

### 3.1 Internal consistency — PASS

- No contradictory requirements remain. B3, B4, B5a resolved the three that existed.
- No conflicting acceptance criteria remain. §12.2 and §12.5 now reference a single seek-latency model.
- No conflicting module ownership remains. The `state/` and `engine/` relationship was reconciled in v3.0 by injection; B7 closed the last construction ambiguity.
- Cross-references verified: every section pointer resolves; the §14 rewrite did not orphan a reference.
- All 42 code fences balanced; review annotations fully removed without damaging code-block indentation.

### 3.2 Architecture contracts — PASS

| Module | Public surface | Ownership | Verdict |
|---|---|---|---|
| Simulation engine | `createWorld`, `applyEvent`, `tick(world, events)`, `hash`, `hashParts`, plus per-file APIs | `sim/` — imports nothing outside itself | PASS |
| Routing engine | `recomputeRouting`, `nextHop` | `sim/routing.ts` | PASS — bucket queue, tie-break and cost model all specified |
| Chaos engine | Event constructors, `Scenario`, `IncidentDetector` | `chaos/` — emits only `SimEvent` values | PASS — cascade physics correctly located in `sim/`, not here |
| Replay engine | `EventLog`, `SnapshotStore`, `Timeline`, `ReplayObserver` | `timeMachine/` — must not import `chaos/` | PASS |
| Renderer | `RenderBuffers`, `fillBuffers`, three R3F components | `render/` reads bridge buffers only | PASS — never touches `World` |
| State stores | `SimStore` including `init`, `UiStore` | `state/` — `engine/` type-only | PASS |
| Incident boundary | `IncidentDetector` as passive observer and replay observer | `chaos/incidents.ts` | PASS |
| Worker boundary | `ToWorker` / `FromWorker`, three rotating buffer sets | `engine/simWorker.ts` (gated) | PASS after B6 |

**On the AI incident boundary.** There is no AI or agent subsystem in NEONPULSE v1, by design (§3.2). The incident detector is a passive, deterministic observer — it reads world transitions and emits records; it takes no actions and influences no state. The §13 *Future extension boundary* fixes the contract any future agent layer must respect: read-only on `World`, influence exclusively via `SimEvent` values into the `EventLog`, never invoked inside `tick()`, randomness from a logged seed. The board certifies that boundary as **stated and sufficient**, and notes that adding such a subsystem would require reopening the freeze under §14.3.

### 3.3 Determinism guarantees — PASS

The chain `seed + event log + snapshot sequence` implies identical world state. Verified link by link:

| Link | Mechanism | Where |
|---|---|---|
| No ambient nondeterminism | `sim/` may not read `Date.now()` or `Math.random()`; `rngState` lives inside `World` | D2, §4.6 |
| Ordered iteration | Ascending id everywhere; node sweep offset is `world.tick % N` — tick-derived, not wall-derived | §5.2, §5.3 |
| Event ordering | Events apply only at step 0; `append` throws on `e.tick <= world.tick`; live and replay share one code path | §4.5, §5.2, §6.2 |
| Routing stability | Destination-rooted shortest-path trees plus lower-NodeId tie-breaks make forwarding loop-free by construction | §5.1, §5.3 |
| Arithmetic stability | Only add, subtract, multiply, divide and sqrt; transcendentals confined to layout; `baseLatency` integer-quantized | §4.9, §13.2 |
| No float drift | Integer `progressTicks`, not accumulated reciprocals | §4.4, §4.9 |
| Serialization completeness | Derived state excluded and rebuilt; `freeList` rebuilt ascending; queues logical-order | §6.2 |
| Verification | `hashParts` with a normative coverage set; T1, T2, T2b are the CI merge gate | §5.1, §10 |

**Residual determinism risk: none identified at specification level.** Two runtime risks are noted in §5.

### 3.4 Performance contracts — PASS

Every performance claim in the RFC is either a measurement instruction or a number with its arithmetic shown. Spot-audit:

- **Memory growth** — bounded by `snapshotBudgetBytes` with oldest-first eviction and a pinned tick-0; ladder arithmetic published (96 snapshots ≈ 58 MB ≈ 22 min). The event log grows unbounded but at roughly 40 bytes per event.
- **Snapshot retention** — banded; per-band spans and worst-case seeks tabulated.
- **Packet rendering** — point sprites, position-only attributes, shader-side lerp; triangle and bandwidth budgets stated and made an acceptance criterion via `renderer.info.render.triangles`.
- **Object pooling** — SoA columns, free-list stack, zero steady-state allocation, with a grep-level acceptance check.
- **GPU upload** — attributes uploaded at tick rate not frame rate; instance count at high-water mark; compaction rejected with a stated reason.
- **Worker migration gates** — two explicit numeric triggers: tick p95 above 4 ms, or 60 fps not held at 4x.
- **Replay complexity** — seek time is K times tick time plus decode, with K *derived from a Phase 1 measurement* rather than asserted.

The board specifically notes that K is the only tuning constant in the document **required to be derived from measurement**, and that Phase 1 and Phase 2 acceptance criteria enforce recording it. This is the correct treatment.

### 3.5 Testing completeness — PASS

Thirteen suites (T1, T2, T2b, T3, T4, T4b, T5, T5b, T6, T7, T8, T9, T10) map onto every phase. Every phase has deterministic tests, invariant assertions, and measurable acceptance gates. The merge gate is T1 plus T2 plus T2b.

One deliberate gap, certified as acceptable: **no component or end-to-end tests for React, Three, or Zustand.** Instanced-mesh component tests assert nothing real. The visual defects that matter — packet streaking, faceting, triangle count — are covered by manual acceptance checkboxes and by `renderer.info` assertions instead.

### 3.6 Phase dependency audit — PASS

The dependency graph is linear and acyclic: 0, 1, 2, 3, 4, 5, 6. Phases 1 through 3 are headless and testable in Node with zero mocks. File ownership is exclusive — no file is written by two phases except three deliberate, documented touch-ups: §12.3 modifies `sim/packets.ts` for the cascade rule, and §12.6 modifies `simController.ts` and `routing.ts` under gates.

Initialization order is now fully specified (B7). Migration between phases requires no rework: the Phase 6 worker path preserves the `SimController` public surface exactly, so Phase 4 and Phase 5 code is untouched by it.

### 3.7 Risk audit — PASS

Genuine implementation blockers: **zero remaining.** Known non-blocking risks are listed in §5.

---

## 4. Certification Checklist

| # | Criterion | Result |
|---|---|---|
| 1 | No contradictory requirements | PASS — 3 found, 3 fixed |
| 2 | No conflicting acceptance criteria | PASS — 2 found, 2 fixed |
| 3 | No ambiguous module ownership | PASS — 1 found, 1 fixed |
| 4 | Every module has a defined public API | PASS — 8 of 8 |
| 5 | Every public API defined exactly once | PASS — verified, no duplicates |
| 6 | Determinism chain closed end to end | PASS — 8 of 8 links |
| 7 | Replay correctness independently testable | PASS — T2, T2b, T3 |
| 8 | Performance claims measurable, not aspirational | PASS — all numeric with stated arithmetic |
| 9 | Every phase has tests and acceptance gates | PASS — 7 of 7 |
| 10 | Phase dependency graph acyclic | PASS — linear |
| 11 | Toolchain compatibility | PASS — 1 blocker found and fixed (B1) |
| 12 | Simulation and rendering separation preserved | PASS — `sim/` imports nothing outside itself |
| 13 | No new features or scope introduced by this pass | PASS — zero |
| 14 | Review annotations removed, RFC formatting intact | PASS — 0 markers, 42 fences balanced, numbering preserved |

---

## 5. Known Remaining Risks

Non-blocking. Each is a runtime or empirical risk no specification can eliminate.

| # | Risk | Severity | Mitigation in the RFC |
|---|---|---|---|
| K1 | **Cascade tuning is empirical.** M, the 0.95 threshold, and the degrade factor decide whether the network melts every run or never cascades. No specification value can be correct a priori | Medium | Named constants in `packets.ts`; §12.3 tests use generous margins so tuning does not churn tests |
| K2 | **`packetMaxAge` mistuned low** silently depresses delivery rate under healthy traffic | Medium | §12.1 requires asserting zero age-drops in a healthy-traffic run |
| K3 | **The retention ladder rests on a measured snapshot size.** If real packets exceed the ~600 KB estimate, the 22-minute window shrinks proportionally | Medium | §12.2 requires measured size within ~20% of estimate; budget eviction keeps memory safe regardless |
| K4 | **Triple-buffer rotation is the riskiest code in the project** and is not exercised until Phase 6 | Medium | §12.6 requires the full determinism suite to pass *through* the worker protocol; gated, so it may never be built |
| K5 | **Directional link capacity was twice rejected by review** and carries permanent surface area — four counters, a doubled buffer, split geometry | Low | §14.2 records the accepted cost and the exact revert path |
| K6 | **Shader-side interpolation has no automated test**, by deliberate choice | Low | Manual acceptance checkbox for streaking; T9 covers the buffer math beneath it |
| K7 | **Bucket-queue weight growth.** If a future change makes link weights large, bucket count degrades | Low | `createWorld` asserts the maximum weight is small; §5.3 states the reversion to a heap |

---

## 6. Sonnet Readiness Report

Verification that IMPLEMENTATION_SPEC_FINAL.md is self-contained for a fresh implementing session.

| Requirement | Status | Evidence |
|---|---|---|
| **No architectural decisions remain unresolved** | ✅ CONFIRMED | Every open decision was closed by B1 through B8. The only deferred decisions are §11 items 5 and 6, whose *designs* are fully specified and whose *build trigger* is an explicit numeric gate — a measurement, not a judgment |
| **Every phase is independently implementable** | ✅ CONFIRMED | Each of the 7 phases states goal, files, public APIs, dependencies, acceptance criteria, risks, and implementation order. Phases 1 through 3 need no browser. No phase requires reading another phase source to begin |
| **Every public API referenced is defined exactly once** | ✅ CONFIRMED | 31 public symbols audited across §4, §5.1, §6.2, §7.2, §8.1, §9.1, §12.4, §12.6. No symbol defined twice; no symbol referenced without a definition. `effectiveLatency` was the last ambiguity and is now single-signature |
| **Every acceptance criterion is measurable** | ✅ CONFIRMED | All criteria resolve to one of: a passing named test, a numeric threshold with a stated measurement method, a lint or grep outcome, or a recorded measurement. Subjective criteria are confined to four explicitly visual checks — glide smoothness, streaking, faceting, colour ramp — each paired with a numeric proxy |

**Conclusion.** A fresh Claude Sonnet 5 session can implement NEONPULSE phase by phase using IMPLEMENTATION_SPEC_FINAL.md, TASKS.md, and IMPLEMENTATION_MANIFEST.md alone, without making architectural decisions and without consulting the review history.

---

## 7. Architecture Freeze

🔒 **ARCHITECTURE FROZEN — RFC v1.0.**

The architecture, module boundaries, public interfaces, data model, phase structure, and acceptance criteria in IMPLEMENTATION_SPEC_FINAL.md are the single source of truth. They MUST NOT be altered during implementation.

An implementer encountering a gap MUST treat it as a specification defect and raise it under the §14.3 change-control procedure — not resolve it by local invention. Preference ordering when a change is unavoidable: **determinism correctness, then replay correctness, then simulation and rendering separation, then performance.**

---

## Appendix A — Post-v1 Enhancements

Identified during certification. **None modifies IMPLEMENTATION_SPEC_FINAL.md.** Recorded so they are neither lost nor mistaken for v1 scope.

| # | Enhancement | Why deferred |
|---|---|---|
| A1 | **Bloom post-processing** for the neon look | The drei Bloom component is one element and changes zero architecture. Emissive materials plus a dark background already deliver most of the effect |
| A2 | **Packet picking** via raycast or a GPU id-buffer | §8.3 omits it deliberately — 10k moving instances raycast poorly. The Inspector lists packets at a selected node instead |
| A3 | **Congestion-aware rerouting** | One line: set `routingDirty = true` periodically. Deliberately absent from v1 — routing is congestion-blind by design (§14.2) |
| A4 | **Session sharing by seed plus event log** | Newly *possible* because the arithmetic restriction makes hashes stable across engines. Needs a serialization format and UI that v1 does not have |
| A5 | **Thick links via instanced quads** | Required only if the neon look demands them. §14.2 records it as a known re-architecture with a budget impact |
| A6 | **Topology editor** | Excluded by §1.3. Dense NodeId indexing means v1 cannot delete nodes, only fail them |
| A7 | **Branching timeline tree** | The §6.4 truncate-on-edit model is deliberate. A branch tree is a product feature with its own UI, storage, and merge semantics |
| A8 | **Reverting directional link capacity** | If asymmetric congestion never proves visually informative, §14.2 documents the exact revert |
| A9 | **Delivered and Dropped ordinal simplification** | Both are transient — packets are freed in the same step they reach either state, so the ordinals are written and immediately overwritten by Pooled. Harmless; collapsing them is a cosmetic cleanup |
| A10 | **SharedArrayBuffer or multi-worker simulation** | Far past the 500-node scale target. Would reopen the determinism analysis entirely |

---

*Certification complete. IMPLEMENTATION_SPEC_FINAL.md is frozen at RFC v1.0 and released for implementation.*
