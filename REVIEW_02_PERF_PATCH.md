# NEONPULSE — Performance & Scalability Review #2

**Target:** IMPLEMENTATION_SPEC_V2.md v2.0
**Scope:** scalability, memory efficiency, rendering performance, Web Worker boundaries, routing complexity, replay performance, GPU utilization. Architecture defects resolved in V2 (P1–P6) are out of scope and not re-raised.
**Form:** Patch. Apply the Apply-Now set; do not regenerate the spec.
**Headline:** three of V2's own performance claims are arithmetically wrong, and the spec is silent on packet geometry — which at 10,000 packets is the difference between 60 fps and single digits.

---

## 1. ROI Ranking

Effort: **S** ≤1h · **M** ≤half-day · **L** ≥1 day · **XL** multi-day.
ROI verdict assumes changes land **before** implementation, where all of these are spec edits rather than refactors.

| # | Recommendation | Area | Impact | Effort | ROI | Verdict |
|---|---|---|---|---|---|---|
| **R1** | Packets render as GPU-lerped point sprites; forbid mesh geometry per packet | GPU / render | **High** | M | ★★★★★ | **Apply now** |
| **R2** | Binary snapshot encoding for packets (`Snapshot.state: Uint8Array`) | Memory / replay | **High** | M | ★★★★★ | **Apply now** |
| **R3** | Correct §6.5 snapshot sizing — packets dominate; window is ~5 min, not 17–25 | Memory | **High** | S | ★★★★★ | **Apply now** |
| **R4** | Derive K from measured tick cost; publish `seekMs ≈ K × tickMs` | Replay | **High** | S | ★★★★★ | **Apply now** |
| **R5** | Dial's bucket-queue Dijkstra; correct the 10–30 ms routing estimate | Routing | **High** | M | ★★★★☆ | **Apply now** |
| **R6** | Worker protocol needs **three** buffer sets, not two | Worker | Medium | S | ★★★★☆ | **Apply now** |
| **R7** | State poly budgets for node geometry (≤80 tris) | GPU | Medium | S | ★★★★☆ | **Apply now** |
| **R8** | Node queues as head-index ring buffers; ban `Array.shift()` | Scalability | Medium | S | ★★★☆☆ | Apply now |
| **R9** | `fillBuffers` runs per **frame**, not per tick, when speed > 1 | Render | Medium | S | ★★★☆☆ | Apply now |
| **R10** | `InstancedMesh.count` = high-water mark; reject compaction (breaks interpolation identity) | GPU | Medium | S | ★★★☆☆ | Apply now |
| R11 | Exclude `adjacency` and `config` from snapshots (invariant 5 incomplete) | Memory | Low | S | ★★☆☆☆ | Apply now (consistency) |
| R12 | `routing` as `Int16Array` | Routing | Low | S | ★★☆☆☆ | Defer |
| R13 | Link colors update at tick rate; note the `LineBasicMaterial` linewidth trap | Render | Low | S | ★★☆☆☆ | Defer (flag the trap only) |
| R14 | `eventsAt` returns a shared empty array on the common path | Scalability | Low | S | ★☆☆☆☆ | Defer |
| R15 | Full SoA packet layout (typed-array columns) | Scalability | Medium | L | ★★☆☆☆ | **Defer** — R2 captures most of the value at a fraction of the cost |

**Apply-Now set: R1–R11.** Total spec-edit effort ≈ one session. R15 is the only genuinely large item and it is explicitly deferred because R2 delivers most of its payoff.

**Standing item:** P13 from review #1 (frame budget ignores the speed multiplier) is a performance defect still open in §14. This review confirms its rating: **High / S**. Promote it into the Apply-Now set.

---

## 2. Apply Now

### R1 — Packets must render as GPU-interpolated point sprites, never per-packet mesh geometry

| | |
|---|---|
| **Sections** | §8.1, §8.2, §8.4, §11 (frame budget), §12.4 |
| **Impact** | **High** — the single largest GPU and per-frame CPU item in the project |
| **Effort** | M |

**Current design.** §8.2: "for each active packet, `pos = lerp(prevBuf, currBuf, alpha)` → write `InstancedMesh.instanceMatrix`". Packet geometry is unspecified anywhere in the document.

**Recommended replacement.** Add to §8.1 and §8.2:

> Packets MUST be drawn as camera-facing point sprites — a single unit quad (2 triangles) instanced, or `THREE.Points` — never a mesh per packet. Per-packet GPU data is **position only**: two `InstancedBufferAttribute`s of 3 floats (`aPrev`, `aCurr`), not a `Matrix4`.
>
> Interpolation MUST happen in the vertex shader: `position = mix(aPrev, aCurr, uAlpha)`, with `uAlpha` a uniform. `useFrame` therefore writes **one uniform per frame** for packets. The position attributes are uploaded only when a tick produces new data (≤30 Hz), not per frame.

Amend the §11 frame budget line to `useFrame writes ≤ 0.5 ms` and note the packet path is now a single uniform assignment.

**Reasoning.** Three compounding costs, all removed at once.

1. **Geometry.** The spec never rules out spheres. Three.js `SphereGeometry` defaults to 32×16 segments ≈ 1,024 triangles. 10,000 packets × 1,024 = **10.2 million triangles per frame** for objects that occupy a few pixels each. Point sprites: 20,000 triangles. A ~500× reduction, and nothing about the neon look is lost — packets *are* glowing dots.
2. **Bandwidth.** `instanceMatrix` is 16 floats/instance = 640 KB re-uploaded every frame at 60 fps ≈ **38 MB/s**. Two position attributes are 24 bytes/instance = 240 KB, uploaded at tick rate (30 Hz) ≈ 7 MB/s — and only when a tick actually occurred.
3. **CPU.** Composing 10,000 `Matrix4`s per frame is 160,000 float writes plus call overhead: realistically 1–3 ms against a 2 ms budget, on the main thread, every frame. GPU-side lerp reduces the per-frame packet cost to writing `uAlpha`.

**Tradeoff.** Requires a custom `ShaderMaterial` (or `onBeforeCompile`) instead of a stock material, and per-packet rotation/scale is no longer expressible. Neither is wanted: packets are dots, and §8.3 already omits packet picking. Accept the small shader for a ~500× triangle reduction and a near-zero per-frame CPU cost.

---

### R2 — Binary snapshot encoding for packets

| | |
|---|---|
| **Sections** | §4.7, §6.2, §6.5, §6.6, §11, §12.2 |
| **Impact** | **High** — restores the "no periodic serialization hitch" property P5 was supposed to deliver |
| **Effort** | M |

**Current design.** `Snapshot.state: string` — JSON of the whole non-derived world, including all 10,000 `Packet` objects. §11 claims P5 "removed the periodic multi-millisecond `JSON.stringify` hitch".

**Recommended replacement.**

1. §4.7: `state: Uint8Array` (was `string`). `bytes` becomes `state.byteLength`.
2. §6.2 serialization contract: *"`serialize` MUST encode the packet pool as packed binary columns (Int32 for ids/nodes/links/ticks/enums, Float32 for `linkProgress`) rather than JSON objects. Nodes and links MAY remain JSON in v1. `deserialize` MUST reverse this exactly."*
3. §11: replace the P5 hitch claim with the corrected accounting from R3.

**Reasoning.** P5 removed `routing` (~1.5 MB) and the spec then declared the hitch gone. It is not: a `Packet` serializes to roughly 200 bytes of JSON — `linkProgress` alone emits up to 20 characters — so 10,000 packets are **~2 MB**, now the dominant term. `JSON.stringify` over 2 MB of object-heavy data runs ~10–20 ms; `JSON.parse` plus allocating 10,000 objects on seek runs ~20–40 ms. That is a 10–20 ms hitch every 300 ticks — every 10 seconds of a 60 fps demo — plus 20–40 ms added to every seek.

Binary columns are ~48 bytes/packet = **480 KB** (4× smaller) at memcpy speed (**~50× faster**). `Uint8Array` is also directly transferable to the Phase 6 worker, where a JSON string is not.

**Tradeoff.** Snapshots stop being human-inspectable, and encoder/decoder must stay in lockstep with the `Packet` field list — a silent-corruption risk if a field is added later. Mitigate by asserting a field-count/version byte in the header; test T3's round-trip hash equality catches any mismatch immediately.

---

### R3 — §6.5's snapshot sizing is wrong by ~4×

| | |
|---|---|
| **Sections** | §6.5, §12.2 |
| **Impact** | **High** — a load-bearing memory estimate that is off by a factor of four |
| **Effort** | S |

**Current text.** "Post-P5 a snapshot is roughly 400–700 KB at the scale target… A 64 MB budget therefore retains on the order of 100–150 snapshots ≈ 30,000–45,000 ticks ≈ **17–25 minutes** of history."

**Recommended replacement.** Replace with the actual arithmetic, split by encoding:

> **JSON encoding (v1 as written):** nodes ≈ 200 KB, links ≈ 240 KB, packets ≈ **2.0 MB** → **~2.4 MB/snapshot**. A 64 MB budget retains ~26 snapshots ≈ 7,800 ticks ≈ **4.3 minutes**.
> **With R2 (binary packets):** ~920 KB/snapshot → ~70 snapshots ≈ 21,000 ticks ≈ **11.6 minutes**.
> **With R2 extended to nodes and links:** ~600 KB/snapshot → ~106 snapshots ≈ 31,800 ticks ≈ **17.7 minutes** — the figure §6.5 currently claims without the encoding that would produce it.

**Reasoning.** The 400–700 KB estimate silently assumed packets cost about what nodes cost. They do not: the packet pool is 20× the node count and each packet carries twelve fields including a float that JSON renders at full precision. The error propagates directly into the user-visible retained window — the difference between "scrub back four minutes" and "scrub back twenty" — and into whether §12.2's budget criterion is a meaningful constraint.

**Tradeoff.** None; this is an arithmetic correction. It does, however, make R2 load-bearing rather than optional: without R2 the retained window is under five minutes at the default budget.

---

### R4 — Seek latency is `K × tickMs`; K=300 cannot satisfy the ≤250 ms criterion

| | |
|---|---|
| **Sections** | §4.2, §6.3, §6.5, §12.2 |
| **Impact** | **High** — V2's rescoped seek criterion is still unachievable |
| **Effort** | S |

**Current design.** `snapshotInterval` default 300. §12.2: "Seek to any tick within the retained window completes ≤ 250 ms." §11 budgets tick at ≤4 ms.

**Recommended replacement.** State the governing relation and make K derived rather than asserted. Add to §6.5:

> **Seek latency is `seekMs ≈ K × tickMs + decodeMs`.** At the §11 budget of 4 ms/tick, K=300 yields **~1,200 ms** — nearly 5× the §12.2 criterion. K MUST be chosen from the *measured* Phase 1 tick cost against a stated target: `K = floor(targetSeekMs / measuredTickMs)`. At 4 ms/tick and a 250 ms target, K ≈ 60.
>
> K is the knob in a three-way tension — **seek latency × history depth × memory** — since halving K doubles snapshot count for the same span. Phase 2 MUST record the measured tick cost and the resulting K rather than shipping the placeholder 300.

Amend §12.2's criterion to: *"Seek within the retained window completes ≤ 250 ms **at the K derived from the measured tick cost**; the chosen K and the measurement behind it are recorded in the phase output."*

**Reasoning.** V1 shipped an impossible seek criterion; review #1 rescoped it to the retained window but left K=300 and never checked K against the tick budget. 300 ticks × 4 ms is 1.2 s — the same class of error, one order of magnitude smaller. Publishing the relation makes the criterion self-checking instead of aspirational, and surfaces the depth/memory cost of tightening it.

**Tradeoff.** K≈60 means 5× more snapshots for the same history span, so R2's size reduction is what keeps the retained window usable. R3, R4, and R2 are a single interlocking set — apply all three or none.

---

### R5 — Replace the binary heap with Dial's bucket queue; the routing estimate is ~2–5× optimistic

| | |
|---|---|
| **Sections** | §5.1, §5.3, §11 item 5, §12.6 |
| **Impact** | **High** — the §11 item 5 gate trips immediately and predictably as written |
| **Effort** | M |

**Current design.** §5.3: "Dijkstra × 500 destinations on a 2k-edge graph is ~10–30 ms". Queue implementation unspecified. Staged recompute is a gated Phase 6 item.

**Recommended replacement.** Specify the queue and correct the estimate in §5.1/§5.3:

> `recomputeRouting` MUST use a **bucket queue (Dial's algorithm)**, not a comparison heap. Link weights are small integers (`baseLatency` × status penalty), so bucket count is `maxWeight × V` and the per-destination cost is `O(E + maxWeight·V)` with no comparisons and no per-visit allocation. Buckets MUST be preallocated once and reused across destinations.
>
> Expected cost: ~3.5M simple operations for a full 500-destination sweep ≈ **5–10 ms**. For reference, a carefully written typed-array binary heap costs ~40 ms and a naive object-based heap 100–150 ms.

**Reasoning.** The published 10–30 ms figure understates a typed-array binary heap by roughly 2× and an idiomatic object-heap implementation by 5×. That matters because §11 item 5's gate is *"topology-event recompute stutter > ~30 ms observed"* — a naive implementation trips it on the first `node:fail`, which chaos scenarios fire continuously, making the "gated, build only if measured" discipline meaningless for this item. Dial's is simultaneously **faster and less code** than a heap for small integer weights: an array of buckets and a scanning cursor, no sift-up/sift-down, no decrease-key. It also composes with deferred P10 (integer latencies), which is what guarantees the weights stay small integers.

**Tradeoff.** Dial's degrades if `maxWeight` grows large (bucket count is `maxWeight × V`), so `baseLatency` and the degrade penalty MUST stay small integers — worth a named constant and an assertion at world creation. If a future feature needs continuous or large weights, this reverts to a heap.

---

### R6 — The worker protocol needs three buffer sets, not two

| | |
|---|---|
| **Sections** | §12.6 |
| **Impact** | Medium — as specified, the worker path silently breaks interpolation |
| **Effort** | S |

**Current design.** "Ping-pong transferable buffers: worker owns one set, main owns the other, swap on each frame message."

**Recommended replacement.**

> Interpolation requires the main thread to hold **both** `prev` and `curr` simultaneously while the worker writes the next tick — therefore **three** buffer sets are required, rotating: main holds prev + curr, worker owns the third. On each `frame` message the main thread transfers its now-stale `prev` back to the worker and promotes `curr` to `prev`.
>
> The worker MUST post one `frame` message **per tick** (≤30 Hz), never per rendered frame — it has no frame clock. `useFrame` MUST tolerate any frame in which no new buffer arrived, and MUST check for a neutered (transferred-away) buffer before reading.
> `stats` and `incidents` messages MUST be throttled to the §9 UI rate (4 Hz); posting the incident array per tick structured-clones a growing object array 30× per second.

**Reasoning.** Two sets means the buffer the main thread still needs as `prev` is exactly the one the worker is overwriting — packets would lerp from garbage or from a stale tick. This is a correctness bug that only appears once Phase 6 is built, at which point the buffer-ownership code is already written against the wrong count. It costs one paragraph now and a rewrite later. The tick-rate clarification matters equally: a naive reading of "on each frame message" invites 60 Hz posting from a 30 Hz producer.

**Tradeoff.** One extra buffer set of memory (~360 KB at target scale with R1's position-only layout). Trivial.

---

### R7 — State node geometry poly budget

| | |
|---|---|
| **Sections** | §8.1, §8.4 |
| **Impact** | Medium |
| **Effort** | S |

**Current design.** Node geometry unspecified; §8 says only "InstancedMesh; color/scale by status & load".

**Recommended replacement.** Add to §8.4: *"Node geometry MUST be low-poly — `IcosahedronGeometry(r, 1)` (80 triangles) or lower. Stock `SphereGeometry` defaults (32×16 ≈ 1,024 triangles) are forbidden: 500 nodes would cost ~512k triangles for objects a few pixels wide."*

**Reasoning.** Same class of omission as R1, one order of magnitude smaller. 512k triangles is not fatal on a mid-range GPU but it is roughly 25× the necessary vertex load for background geometry, and it is the kind of default nobody revisits once the scene "looks fine". One sentence removes it permanently.

**Tradeoff.** Low-poly nodes are visibly faceted at close camera range. Acceptable — and with emissive neon materials, faceting reads as intentional.

---

### R8 — Node queues as head-index ring buffers

| | |
|---|---|
| **Sections** | §4.3, §5.2 step 5b |
| **Impact** | Medium — worst precisely during the congestion scenarios the demo exists to show |
| **Effort** | S |

**Current design.** `queue: PacketId[]`; step 5b "dequeue up to node capacity". `queueCapacity` is never given a numeric bound.

**Recommended replacement.** Add to §4.3: *"`queue` MUST be a fixed-size ring buffer (`Int32Array` of `queueCapacity` plus `head`/`count` indices). `Array.shift()` MUST NOT be used — it is O(n) and runs on the hottest path under exactly the congestion conditions the simulation is built to exhibit. `queueCapacity` MUST be a small power of two (default 128)."*

**Reasoning.** `shift()` on a packed array is a memmove of the remaining elements. With full 128-deep queues and ~8 dequeues per node per tick, that is ~1,000 element moves per node × 500 nodes = **~500k element moves per tick**, 15M/s at 30 tps — all of it pure waste, and all of it appearing only under congestion, i.e. never during light-traffic development and always during the demo. A ring buffer is fewer lines than the array version and eliminates queue-growth allocation, supporting §11 item 2's zero-allocation claim.

**Tradeoff.** Fixed capacity must be decided up front rather than growing. That is already the design — `queueCapacity` exists and queue-full is a modeled drop reason.

---

### R9 — `fillBuffers` runs per frame, not per tick, when speed > 1

| | |
|---|---|
| **Sections** | §8.1, §8.2, §11 |
| **Impact** | Medium |
| **Effort** | S |

**Current design.** §8.1: "after each tick: swap, then write". §8.2's accumulator may run up to 4 ticks per frame.

**Recommended replacement.** Add to §8.2: *"`fillBuffers` MUST run at most twice per rendered frame — only for the final two ticks of the accumulator batch. Intermediate ticks within a batch MUST NOT fill buffers; their output is discarded before it can be displayed."*

**Reasoning.** At 4× speed the accumulator runs ~2–4 ticks per frame and the current wording fills buffers after every one, of which only the last two can possibly be rendered. That is 50–75% of bridge work thrown away — and at high speed the frame is already the most contended (see standing item P13). The fix is a conditional on the loop index.

**Tradeoff.** None at speed 1×, where the batch is 0–1 ticks and behavior is unchanged.

---

### R10 — `count` as high-water mark; compaction explicitly rejected

| | |
|---|---|
| **Sections** | §8.1, §8.4 |
| **Impact** | Medium |
| **Effort** | S |

**Current design.** `packetActive: Uint8Array` flags per pool slot; nothing bounds how many instances are drawn.

**Recommended replacement.** Add to §8.4:

> The packet `InstancedMesh.count` MUST be set to the pool **high-water mark** (highest occupied slot + 1), not `maxPackets`, so an early or lightly-loaded session does not pay vertex cost for 10,000 empty slots. Inactive slots below the mark MUST be degenerated in-shader (zero size via `aPrev == aCurr` sentinel or a zeroed size attribute).
>
> **Compaction — packing active packets densely into the front of the buffer — is explicitly rejected.** Dense indices are not stable across ticks: one low-id packet spawning or dying shifts every subsequent packet's index, so `aPrev[i]` and `aCurr[i]` would refer to different packets and every packet would lerp toward a stranger's position. Slot-indexed (sparse) buffers are what make R1's GPU interpolation correct.

**Reasoning.** The obvious optimization here is compaction, and it is wrong for a non-obvious reason that will cost someone a day to rediscover from a screen full of streaking packets. Recording the rejection with its reason is worth more than the high-water-mark tweak itself. The high-water mark captures most of the available win (early-session and light-load frames) at zero risk.

**Tradeoff.** A single long-lived high-id packet pins the mark high. Acceptable — it degrades to today's behavior, never worse.

---

### R11 — `adjacency` and `config` do not belong in snapshots

| | |
|---|---|
| **Sections** | §4.6, §6.2, §13 invariant 5 |
| **Impact** | Low (memory), Medium (invariant consistency) |
| **Effort** | S |

**Current design.** Invariant 5 states "snapshots contain no derived state", but §6.2's serialization contract excludes only `routing`. `adjacency` is derived from `links`; `config` is immutable for the world's lifetime and is duplicated into every snapshot.

**Recommended replacement.** Extend the §6.2 contract: *"`serialize` MUST NOT emit `routing`, `adjacency`, or `config`. `deserialize` MUST rebuild `adjacency` from `links` and take `config` from the owning `SnapshotStore`, which holds the single immutable copy."*

**Reasoning.** P5 established the principle and applied it to one field. `adjacency` is the same category — a pure function of `links` — so leaving it in means invariant 5 is already false in the document that introduces it, which is how invariants start being ignored. The memory saving is modest (~20 KB/snapshot for adjacency, ~200 bytes for config) but the consistency is not optional.

**Tradeoff.** `deserialize` grows an adjacency rebuild (one pass over 2,000 links, microseconds) and needs a `config` reference passed in — a signature change from `deserialize(s)` to `deserialize(s, config)`.

---

## 3. Deferred

| # | Item | Impact | Effort | Why deferred |
|---|---|---|---|---|
| **R15** | Full SoA packet layout — replace `Packet[]` with typed-array columns | Medium | **L** | Would speed the step-5c hot loop (better cache locality over 10k objects) and make snapshots free. But **R2 already captures the snapshot win at M effort**, and the hot-loop gain is ~0.3–0.5 ms of a 4 ms budget. Revisit only if Phase 1 measurement shows tick p95 above budget — at which point this competes directly with the Phase 6 worker for the same problem. |
| R12 | `routing` as `Int16Array` (node ids < 32,767) | Low | S | Halves the routing table to 500 KB and its cache footprint on the `nextHop` hot path. Real but small; revisit with R15 if the packet loop is ever profiled. |
| R13 | Link colors at tick rate, not frame rate | Low | S | 4,000 float writes per frame is already negligible. **However — flag now:** `LineBasicMaterial` ignores `linewidth` on nearly all platforms (always 1 px). If the neon look later demands thick links, `LineSegments` must be replaced by instanced quads, which changes the Links draw call and its budget. Record the constraint in §8.4 so it is not discovered during visual tuning. |
| R14 | `eventsAt` returns a shared frozen empty array | Low | S | Allocates one empty array per tick (~30/s live, 300 per seek). Genuine garbage, negligible volume. |

---

## 4. Interlocks and Application Order

R2, R3, and R4 are one decision, not three: R3 shows the retained window is ~4 minutes as written, R4 shows K must shrink ~5× to meet the seek criterion (shrinking it further), and R2 is the only thing that buys back enough size to leave a usable window. **Applying R4 without R2 halves the history to roughly two minutes.**

Recommended order:

1. **R3** — correct the arithmetic first; it is the evidence for R2 and R4.
2. **R2** — binary packet encoding.
3. **R4** — derive K, restate the seek criterion against measured tick cost.
4. **R1**, **R7**, **R10** — the render/GPU set; R10's rejection note depends on R1's interpolation scheme.
5. **R5** — routing queue and corrected estimate.
6. **R8**, **R9**, **R11** — independent, any order.
7. **R6** — Phase 6 protocol; no dependencies, but it only matters once the worker gate trips.

**Also promote:** standing item **P13** (frame budget ignores the speed multiplier) from §14 into this set — confirmed High/S, and R9 partially addresses the same frame.

**Unchanged by this review:** decisions D1–D7, all module boundaries, the file tree, the phase structure, the dependency list, and every architectural fix from review #1. Every recommendation above is a constraint, a corrected number, or a deletion.
