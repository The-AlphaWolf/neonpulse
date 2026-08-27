# CHANGELOG — IMPLEMENTATION_SPEC v2.0 → v3.0

**Applied:** all eleven Apply-Now recommendations (R1–R11) from REVIEW_02_PERF_PATCH.md, plus promoted standing item **P13** from review #1.
**Not applied:** R12–R15 and the remaining review #1 Should Fix items — tracked in §14.1 / §14.2.
**Unchanged:** decisions D1–D7, module boundaries, file tree, phase structure, dependency list, every architecture fix from v2. No new features, no new modules, no new packages. Every change is a constraint, a corrected number, or a deletion.

Applied clauses are marked [Rn] inline throughout the spec, alongside v2's [Pn] markers. Marker counts: R1×8, R2×14, R3×2, R4×8, R5×4, R6×5, R7×2, R8×7, R9×3, R10×6, R11×8.

---

## R1 — Packets render as GPU-interpolated point sprites

**Defect:** packet geometry was unspecified. Stock `SphereGeometry` (≈1,024 tris) × 10,000 packets = **10.2M triangles/frame**. `instanceMatrix` re-uploaded 640 KB every frame (~38 MB/s) and composing 10k `Matrix4`s cost 1–3 ms against a 2 ms budget.

| Section | Change |
|---|---|
| §8.1 | `RenderBuffers` respecified: `packetPos` feeds instanced `aPrev`/`aCurr` attributes; `packetActive` replaced by `packetSize` (zero degenerates a slot); slot-indexing declared mandatory. |
| §8.2 | Packet path in `useSimFrame` reduced to **one uniform write** (`uAlpha`); shader computes `mix(aPrev, aCurr, uAlpha)`; attributes upload at tick rate, not frame rate. |
| §8.4 | New rationale bullet with the full three-way cost accounting (geometry / bandwidth / CPU) and the `ShaderMaterial` tradeoff. |
| §11 | `useFrame writes` budget 2 ms → **0.5 ms**; perf item 3 notes tick-rate attribute upload. |
| §10 T9 | Interpolation is now shader-side; T9 asserts endpoint correctness, `packetSize`, and `packetCount` instead. |
| §12.4 | New acceptance: triangles < ~50k at target scale; no per-packet `Matrix4`. New risk entry — the stock three.js path is the trap. |

## R2 — Binary snapshot encoding for packets

**Defect:** §11 claimed P5 removed the periodic `JSON.stringify` hitch. False — removing `routing` only promoted packets to the dominant term: ~2 MB of JSON, 10–20 ms stringify per capture, 20–40 ms parse plus 10k object allocations per seek.

| Section | Change |
|---|---|
| §3.1 | `serialize.ts` comment updated to binary packet columns. |
| §4.7 | `Snapshot.state`: `string` → **`Uint8Array`**; `bytes` → `byteLength`. |
| §6.2 | `serialize(world): Uint8Array` / `deserialize(bytes, config): World`. New **Encoding contract**: Int32/Float32 packed columns, version + field-count header, decoder must reject a mismatch. |
| §6.3 | `decodeMs` is a column copy, not a `JSON.parse`. |
| §6.6 | New rationale bullet: 4× smaller, ~50× faster, transferable to the Phase 6 worker where a string is not. Codec-drift tradeoff recorded. |
| §11 | P5 hitch claim corrected to state what actually removes it. |
| §10 T3, §12.2 | Assert binary decode and header rejection; assert measured size within ~20% of estimate and no visible hitch over 5 minutes. |

## R3 — §6.5 snapshot sizing corrected (~4× error)

**Defect:** "400–700 KB per snapshot → 17–25 minutes retained" assumed packets cost about what nodes cost. The pool is 20× the node count at ~200 bytes of JSON each.

| Section | Change |
|---|---|
| §6.5 | Estimate replaced with a three-row arithmetic table: JSON throughout ~2.4 MB → **4.3 min**; binary packets ~920 KB → **11.6 min**; binary throughout ~600 KB → **17.7 min** (the figure v2 claimed without the encoding that produces it). States explicitly that **R2 is load-bearing, not an optimization**. |

## R4 — K derived from measured tick cost

**Defect:** v2 rescoped the seek criterion to the retained window but left `snapshotInterval = 300` unchecked against the 4 ms tick budget. 300 × 4 ms = **1,200 ms** vs a ≤250 ms criterion — the same class of error as v1's, one order smaller.

| Section | Change |
|---|---|
| §4.2 | `snapshotInterval` documented as derived, not defaulted: K = floor(targetSeekMs / measuredTickMs); placeholder 60. |
| §6.3 | Publishes seekMs ≈ K × tickMs + decodeMs. |
| §6.5 | New **Choosing K** bullet with the K≈60 derivation, plus the three-way tension bullet (seek latency × history depth × memory) and its interaction with R2/R3. |
| §12.1 | New acceptance: steady-state tick cost measured and **recorded** for Phase 2 to consume. |
| §12.2 | Criterion rewritten to "≤250 ms at the K derived from the measured tick cost"; K, the measurement, and the resulting window in minutes must all be recorded. Phase order now begins with deriving K. |
| §13 | Invariant 6 amended — K is derived, not tuned by feel. |

## R5 — Dial bucket queue; routing estimate corrected

**Defect:** "~10–30 ms" understated a typed-array binary heap by ~2× and a naive object heap by ~5×. §11 item 5's gate ("stutter > 30 ms") therefore trips on the first `node:fail`, and chaos fires those continuously — making the "build only if measured" discipline meaningless for that item.

| Section | Change |
|---|---|
| §3.1, §5.1 | `recomputeRouting` MUST use a bucket queue (Dial), buckets preallocated once and reused; `maxWeight` asserted small at `createWorld`. |
| §5.3 | Corrected cost model: bucket queue **~5–10 ms**, typed-array heap ~40 ms, object heap 100–150 ms. Notes the bucket queue is faster *and less code* than a heap for small integer weights. |
| §11 item 5 | Gate annotated: with the bucket queue it should stay untripped; with a heap it trips immediately. |
| §12.1 | New acceptance: sweep measured and logged; over 30 ms means a heap crept in. |

## R6 — Worker protocol needs three buffer sets

**Defect:** "worker owns one set, main owns the other" — but interpolation requires the main thread to hold `prev` and `curr` simultaneously while the worker writes the next tick. Two sets means the worker overwrites exactly the buffer still needed as `prev`.

| Section | Change |
|---|---|
| §12.6 | Ping-pong replaced by **three rotating sets** with the transfer/promote cycle spelled out (~360 KB extra). New **Message rate** clause: `frame` per tick (≤30 Hz) not per frame; `useFrame` must tolerate a missing or neutered buffer; `stats`/`incidents` throttled to 4 Hz. |
| §11 item 6 | Table entry updated to three sets. |
| §12.6 | Acceptance + risk entries for rotation correctness and message rates. |

## R7 — Node geometry poly budget

| Section | Change |
|---|---|
| §8.4 | Node geometry MUST be ≤80 triangles (`IcosahedronGeometry(r, 1)`); stock `SphereGeometry` defaults forbidden — 500 nodes would cost ~512k triangles, ~25× the necessary load. Faceting tradeoff noted. |
| §12.4 | Acceptance checkbox. |

## R8 — Node queues as ring buffers

**Defect:** `queue: PacketId[]` with implied array-shift dequeue is O(n). With 128-deep queues and ~8 dequeues per node per tick that is ~500k element moves per tick — occurring *only* under congestion, i.e. never during light-traffic development and always during the demo.

| Section | Change |
|---|---|
| §4.3 | `queue: PacketId[]` → `queue: Int32Array` + `queueHead` + `queueCount`; `queueCapacity` given a default (128, power of two). |
| §5.2 step 5b | Dequeue via ring cursor; `Array.shift()` explicitly forbidden. |
| §11 item 2 | Ring buffers named as part of the zero-allocation guarantee. |
| §12.1 | Acceptance: a grep for the shift call over `src/sim/` returns nothing. |

## R9 — fillBuffers at most twice per frame

**Defect:** "after each tick" meant up to 4 fills per frame at 4× speed, of which only the last two can be displayed — 50–75% waste in the most contended frame.

| Section | Change |
|---|---|
| §8.1 | New **Call frequency** clause: at most twice per frame, only the final two ticks of the accumulator batch. Unchanged at 1×. |
| §11 | Frame budget notes fillBuffers is charged at most twice per frame regardless of batch size. |
| §12.4 | Acceptance: instrument a per-frame call counter in the dev HUD. |

## R10 — High-water-mark count; compaction rejected

| Section | Change |
|---|---|
| §8.1 | `packetCount` (high-water mark) added; `packetSize` zeroes unoccupied slots. |
| §8.4 | Two new bullets: `InstancedMesh.count` = high-water mark; and **compaction explicitly rejected** — dense indices are not stable across ticks, so `aPrev[i]`/`aCurr[i]` would refer to different packets and every packet would lerp toward a stranger. Recorded because the symptom (streaking packets) costs a day to trace. |
| §10 T9, §12.4 | Assertions for `packetSize`, `packetCount`, and slot-indexing. |

## R11 — adjacency and config out of snapshots

**Defect:** invariant 5 said "no derived state" but §6.2 excluded only `routing`. `adjacency` is a pure function of `links`; `config` is immutable and was duplicated into every snapshot — the invariant was already false in the document that introduced it.

| Section | Change |
|---|---|
| §4.6 | `adjacency` marked DERIVED, NOT SNAPSHOTTED. |
| §6.2 | Exclusion contract extended to `routing`, `adjacency`, `config`; `deserialize` rebuilds adjacency and takes config from the SnapshotStore single immutable copy. |
| §6.6 | Rationale generalized across all three. |
| §10 T3, §12.2 | Assert all three absent and correctly reconstituted. |
| §13 | Invariant 5 rewritten. |

## P13 (promoted from review #1) — Frame budget scoped to 1×

| Section | Change |
|---|---|
| §11 | Budget restated as **"at 1× speed"**, with the arithmetic: 4× steady state ≈ 2 ticks/frame ≈ 8 ms; the spiral guard 4-tick cap ≈ 16 ms, blowing the frame alone. **fps degradation above 2× is by design** in direct mode, and restoring 60 fps at 4× is an explicit worker-gate trigger. |
| §11 item 6 | Worker gate widened: tick p95 > 4 ms **or** 60 fps not held at 4×. |
| §12.4, §12.6 | Acceptance scoped to 1×; fps at 2× and 4× measured and recorded as the gate input. |
| §14.1 | P13 marked applied. |

---

## Structural changes

| Change | Origin |
|---|---|
| Header → v3.0, supersedes v2.0; Changes row lists both review passes | bookkeeping |
| Marker legend extended: [Pn] = review #1 (architecture), [Rn] = review #2 (performance) | bookkeeping |
| §14 split into **§14.1** (review #1 items) and **§14.2** (review #2 items); TOC updated | bookkeeping |
| §14.2 records R12–R15 deferred with reasons — including the `LineBasicMaterial` linewidth constraint (R13) so it is not discovered during visual tuning, and why **R15 (full SoA packets) loses to R2** on ROI | R12–R15 |

## Verification status

| Property | v2.0 | v3.0 |
|---|---|---|
| Unachievable performance criteria | 2 (≤250 ms seek at K=300; "hitch removed") | **0** |
| Incorrect published estimates | 2 (snapshot size ~4×; routing cost 2–5×) | **0** |
| Unspecified render geometry | 2 (packets, nodes) | **0** |
| Known worker-protocol defects | 1 (two buffer sets) | **0** |
| Derived state in snapshots | 2 (adjacency, config) | **0** |
| Internal contradictions | 1 (§2.3 vs §9.1 — P14, deferred) | **1** (unchanged; P14 still deferred) |

**Blocking status:** Phases 0–2 unblocked. Review #1 Should Fix items P7, P8, P10, P11 remain recommended before Phase 1 sign-off; P12 before Phase 4; P14 anytime.

---

## Addendum — P14 applied (contradiction resolved)

Applied after the v3.0 pass, in place. v3.0 now carries **zero internal contradictions**.

**Defect:** §2.3's dependency table allowed `state/` to import from `sim/` only, while §9.1 required `simStore` actions to "delegate to `SimController`" — which lives in `engine/`. §12.5 acknowledged the tension as a *risk* rather than specifying the rule. A dependency table the spec's own design violates gets ignored wholesale, taking the far more important `sim/` boundary with it.

**Resolution — injection, with a type-only import exception.** The controller writes the store (§2.2's arrow points `engine/ → state/`), so the store must never construct or import the controller as a value. TypeScript `import type` is permitted because it is erased at compile time and creates no runtime edge.

| Section | Change |
|---|---|
| §2.3 | Table row: `state/` may use `sim/` (types only) plus `engine/` **type-only**. New rule paragraph: no value import of `engine/` at module scope; controller arrives via `simStore.init(controller)` from `App.tsx`; lint must permit `import type` and reject a value import. |
| §9.1 | `SimStore` gains `init(controller: SimController): void`, annotated as type-only import; every other action delegates through the stored reference and throws if called before `init`. |
| §9.2 | New ownership **rule 0**: `App.tsx` constructs the controller and calls `init` before any panel renders. Actions before `init` MUST throw — never no-op silently, which presents as a dead UI with no error. |
| §9.3 | New rationale: **injection over import** — why a direct import would close an `engine/ ⇄ state/` cycle, and why one action is the right price for a rule that stays true. |
| §12.0 | New lint acceptance: a value import of `../engine/simController` inside `src/state/` fails; `import type` passes. |
| §12.5 | Risk entry replaced by the specified wiring; the "§2.3 still needs amending" note is gone. |
| §12.5 | New acceptance: `init` called exactly once from `App.tsx`; a unit test asserts a pre-`init` action throws. |
| §13 | Invariant 1 extended to cover the `state/` → `engine/` value-import ban. |
| §14.1 | P14 marked **Applied**. |

**Verification status updated:** internal contradictions v3.0 = **0** (was 1).

**Still deferred from review #1:** P7, P8, P10, P11 (recommended before Phase 1 sign-off), P12 (before Phase 4), P16–P19. From review #2: R12–R15.

---

# CHANGELOG — v3.0 → v3.1

**Applied:** every remaining open review item — P7, P8, P10, P11, P12, P16, P17, P18, P19 and R12, R13, R14, R15.
**Result:** §14 is no longer a backlog. It is now a **Review Closure Record** — zero open items across both reviews.
**Unchanged:** decisions D1–D7, module boundaries, file tree, phase structure, dependency list. No new features, no new modules, no new packages.

Two items need explicit notes before the table:

- **P9 was not applied — it is superseded.** R15 replaces `Packet[]` with typed-array columns, so "serialize only active packets" becomes "emit columns truncated at `highWater` plus an active mask" — smaller and simpler than filtering an object array. Recorded in §6.2 and §14.1 so P9 does not resurface as an oversight.
- **P17 was rejected twice and is applied anyway, at explicit direction.** Both reviews argued shared-medium link semantics are legitimate and directional colouring was not a requirement. The spec now records the decision *and* its cost in §4.9 and §14.1, plus a documented path back (§14.3) if asymmetric congestion never proves visually informative.

## Applied items

| ID | Change | Sections touched |
|---|---|---|
| **P7** | Node visit order rotates by tick — sweep starts at `world.tick % N`. Removes systematic starvation of high-id nodes under saturation, which rendered as permanently dark graph regions. Determinism preserved: the offset is a pure function of `world.tick` | §5.2 step 5b, §5.2 note, §5.3, new test **T4b**, §12.1 |
| **P8** | Float `linkProgress` → integer `progressTicks`. Repeated `+= 1/L` reaches 0.99999…, so a 3-tick link silently took 4. New `effectiveLatency(world, link, fromNode)` clamped ≥ 1. Render fraction moves to `fillBuffers`, where floats are harmless | §4.4, §4.9, §5.1, §5.2c, §8.1, T6, §12.1 |
| **P10** | Sim arithmetic restricted to `+ − × ÷ sqrt`; transcendentals confined to layout; `baseLatency` quantized to integer. Makes hashes stable across JS engines, not merely across runs | §4.9, §13 invariant 2, new test **T10**, §12.1 |
| **P11** | `hashParts()` added with a normative coverage set: excludes `routing`, `adjacency`, `config`, pooled-slot garbage, and `freeList` *order* (length only). T1 now asserts component-wise, so a failure names the diverging component instead of reporting a bare mismatch | §5.1, T1, §13 invariant 2, §12.1 |
| **P12** | After a seek, both render buffers hold the restored tick (write, swap, write) and alpha resets to 0. Without it every scrub lerps 10,000 packets across the graph from a tick minutes away | §8.1, §12.4 |
| **P16** | Exponential retention ladder — bands at K / 4K / 16K, 32 snapshots each. 96 snapshots ≈ 58 MB covering ≈ 22 minutes, versus the ≈ 2.3 minutes K≈60 left under flat retention. New `fastWindowStart()`; scrubber now renders three zones | §6.2, §6.5, §12.2, §12.5 |
| **P17** | Directional link capacity: `admittedThisTick` → `admittedAB`/`admittedBA`, `utilization` → `utilAB`/`utilBA`. Cascade rule fires on either direction but degrades the whole link. `linkUtil` bridge buffer doubles; links render as two half-segments | §4.3, §4.9, §5.2 5a/5b/6, §7.1, §7.3, §8.1, §8.4, §3.1, T6, §12.1, §12.4, §12.5 |
| **P18** | Incident ids derived from `(startTick, kindOrdinal, primarySubjectId)` instead of a counter — a counter restarts on `detector.reset()`, so ids changed under the UI on every seek and click-to-seek acted on stale ids | §4.8, T8, §12.3, §12.5 |
| **P19** | `WorldStats.queued` added. T5 asserts the counter against a full ring walk once per run, so a wrong counter cannot validate itself | §4.6, T5, §12.1 |
| **R12** | `routing` as `Int16Array` with a `nodeCount <= 32_767` assertion — 500 KB not 1 MB, halving the cache footprint of `nextHop`, the most frequent lookup in the tick | §4.6, §4.9, §12.1 |
| **R13** | Link vertex colours refresh at tick rate, not frame rate. The `LineBasicMaterial` `linewidth` limitation is recorded in §8.4 and §14.3 so thick links are a known re-architecture rather than a discovery during visual tuning | §8.2, §8.4, §14.3 |
| **R14** | `eventsAt` returns a shared frozen empty array on the common path; `tick()` must not mutate the array it receives | §6.2, §5.2, §12.2 |
| **R15** | Packet pool becomes a **structure of arrays**: `PacketPool` typed-array columns, enum ordinals instead of string unions, `freeList` as an `Int32Array` stack. `readPacket` provides an object view for the Inspector and tests only. Serialization becomes a column copy, which is what supersedes P9 | §4.4, §4.6, §4.9, §5.1, §5.2c, §6.2, §8.1, §11, §12.1, §12.2, §12.5 |

## Cross-item interactions worth knowing

- **P16 repairs what R4 cost.** Deriving K from measured tick cost pushed K to ≈60, which under flat retention cut the window to ≈2.3 minutes. The ladder restores ≈22 minutes inside the same 64 MB budget. Applying R4 without P16 leaves a two-minute history.
- **R15 makes R2 nearly free.** Binary snapshot encoding was a separate encode step over an object array; with columns in wire layout it is a truncated copy.
- **P8 + P10 + R5 line up.** Integer latencies are what keep the bucket-queue weights small, and integer `progressTicks` removes the last float accumulation from the hot loop.
- **P11 is a prerequisite for R15 and P9-equivalent behaviour.** Rebuilding `freeList` ascending on restore changes its order versus the live run; hashing it by length only is what keeps T2 from failing on a difference that carries no meaning.
- **P17 ripples into rendering.** Directional utilization means one colour per link no longer suffices, so `Links.tsx` draws 4,000 half-segments instead of 2,000 links — still one draw call.

## New tests

| ID | Covers |
|---|---|
| T4b | P7 — low-id and high-id nodes sharing a saturated link achieve comparable throughput |
| T10 | P10 — no transcendental in `sim/`; every `baseLatency` is an integer |

T1 (P11 component hashes), T3 (R15 freeList rebuild), T5 (P19), T6 (P8, P17), T8 (P18) were extended rather than added.

## Verification status

| Property | v3.0 | v3.1 |
|---|---|---|
| Open review items | 13 | **0** |
| Internal contradictions | 0 | **0** |
| Unachievable criteria | 0 | **0** |
| Known determinism defects | 0 | **0** |
| Retained history at 64 MB | ≈2.3 min (K≈60, flat) | **≈22 min** (banded ladder) |
| Float accumulation in hot loop | yes | **none** |
| Cross-engine hash stability | not guaranteed | **guaranteed** (P10) |

**Blocking status:** nothing blocks Phase 0. §11 items 5 and 6 remain measurement-gated by design.
