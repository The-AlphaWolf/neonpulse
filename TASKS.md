# NEONPULSE — Implementation Checklist

**For:** Claude Sonnet 5, implementing phase by phase.
**Authority:** IMPLEMENTATION_SPEC_FINAL.md (RFC v1.0, frozen). This checklist orders the work; the RFC defines it. Where they appear to disagree, the RFC wins and the disagreement is a specification defect to raise under §14.3.
**Companion:** IMPLEMENTATION_MANIFEST.md for the file, interface, and build-order index.

## How to use this document

1. Do phases in order. Each phase depends on the previous one passing its Definition of Done.
2. Do not start a phase until the prior phase Definition of Done is fully green.
3. **Never invent an architectural decision.** If something is undefined, stop and raise it — the RFC is frozen precisely so that this is never necessary.
4. Two measurements must be **recorded**, not merely observed: the Phase 1 steady-state tick cost and the Phase 2 derived K. Later phases consume them.

## Complexity legend

**S** ≤1 hour · **M** ≤half a day · **L** ≥1 day · **XL** multi-day

## Phase summary

| Phase | Title | Complexity | Gate |
|---|---|---|---|
| 0 | Scaffold | S | always |
| 1 | Simulation core | **XL** | always |
| 2 | Time Machine | L | always |
| 3 | Chaos engine | M | always |
| 4 | Rendering | L | always |
| 5 | UI and state | M | always |
| 6 | Performance hardening | M–L | **measurement-gated** |

---

## Phase 0 — Scaffold

**Objective.** A runnable empty app and a working test runner. Nothing else.

**Dependencies.** None.

**Complexity.** S

### Tasks

1. Create `package.json`. Dependencies exactly: `react`, `react-dom`, `three`, `@react-three/fiber`, `@react-three/drei`, `zustand`. Dev: `typescript`, `vite`, `@vitejs/plugin-react`, `vitest`, `eslint`. **No others.**
2. Create `tsconfig.json` with `strict: true`. Note `isolatedModules` is on under Vite — this is why the RFC uses `as const` objects rather than `const enum` (§4.4).
3. Create `vite.config.ts` with the vitest config inline.
4. Create `.eslintrc.cjs` with `no-restricted-imports` encoding the §2.3 dependency table:
   - `src/sim/**` may import only from `src/sim/**`
   - `src/timeMachine/**` may not import `src/chaos/**`
   - `src/state/**` may not **value**-import `src/engine/**` (type-only imports allowed)
5. Create `index.html`, `src/main.tsx`, `src/App.tsx` rendering the word NEONPULSE on black.

### Required tests

None. The lint rules are the test.

### Acceptance criteria

- [ ] `npm run dev` serves the shell.
- [ ] `npm test` runs an empty suite and passes.
- [ ] `npm run build` succeeds.
- [ ] Lint fails on a deliberate `import three` inside `src/sim/`.
- [ ] Lint fails on a deliberate `import '../chaos/incidents'` inside `src/timeMachine/`.
- [ ] Lint fails on a deliberate value import of `../engine/simController` inside `src/state/`, and passes on the equivalent `import type`.

### Definition of Done

All six acceptance boxes green. No source file exists outside those listed above.

---

## Phase 1 — Simulation Core

**Objective.** A headless, deterministic network simulation — topology, routing, traffic, packet movement, congestion, pooling — provable by tests alone, with no rendering.

**Dependencies.** Phase 0. Nothing else: this phase imports no library at all.

**Complexity.** XL — the largest and highest-risk phase in the project.

### Tasks, in order

1. **`sim/types.ts`** — every interface from RFC §4 verbatim: `SimConfig`, `SimNode`, `SimLink`, `PacketPool`, `PacketView`, `SimEvent`, `World`, `WorldStats`, `Snapshot`, `Incident`. Use the `as const` object plus derived union pattern for `PacketStatus` and `DropReason` (§4.4) — **not** `const enum`.
2. **`sim/rng.ts`** — mulberry32. `rngNext(world)` advances `world.rngState`. This is the only source of randomness in `sim/`.
3. **`sim/graph.ts`** — `generateTopology`. Positions may use trigonometry; **any value that enters `World` must be integer-quantized** (§4.9), `baseLatency` above all.
4. **`sim/routing.ts`** — `recomputeRouting` and `nextHop`. One Dijkstra **per destination**, filling by column. **Bucket queue (Dial), not a heap.** Buckets preallocated once at world creation and reused. Ties break to the lower NodeId, including queue key ties.
5. **Write `routing.test.ts` (T4, T4b scaffolding) now**, before continuing.
6. **`sim/world.ts` skeleton** — `createWorld`, `applyEvent`, and `tick(world, events)` with the §5.2 step order. Write the step order first and do not deviate from it. Assert `nodeCount <= 32767` and that the maximum link weight is small.
7. **`sim/traffic.ts`** — `spawnTraffic`, honouring `activeBursts`.
8. **`sim/packets.ts`** — `stepPackets`, `allocPacket`, `freePacket`, `flushNodeQueue`, `effectiveLatency(world, link)`. Node queues are `Int32Array` ring buffers; `Array.shift()` is forbidden. Node sweep starts at `world.tick % N`. Cascade constants live in one named block here.
9. **Write `packets.test.ts` (T5, T5b, T6).**
10. **`sim/hash.ts`** — `hash` and `hashParts`, with exactly the §5.1 coverage set. Excludes routing, adjacency, config, pooled slots; `freeList` contributes only its length.
11. **Write `world.test.ts` (T1, T10) last** — it validates everything above.
12. **Measure and record** steady-state tick cost at target scale. Phase 2 consumes this number.

### Required tests

| ID | File | Asserts |
|---|---|---|
| T1 | `world.test.ts` | Same seed, same events, 2,000 ticks — `hashParts` deep-equal every 100th tick |
| T4 | `routing.test.ts` | Known shortest paths; reroute after link failure; `-1` on partition |
| T4b | `routing.test.ts` | Low-id and high-id nodes sharing a saturated link reach comparable throughput |
| T5 | `packets.test.ts` | `spawned === delivered + dropped + inFlight + queued`, plus the counter checked against a full ring walk |
| T5b | `packets.test.ts` | Free slots stabilise above zero over 5,000 ticks with a stalled queue; a failed node returns all its slots |
| T6 | `packets.test.ts` | Queue growth, queue-full drops, rising latency; directional independence; a latency-L link delivers in exactly L ticks |
| T10 | `world.test.ts` | No transcendental in `sim/`; every `baseLatency` is an integer |

### Acceptance criteria

- [ ] T1 passes, including runs with mid-stream events.
- [ ] T4 passes including the equal-cost-tie loop-freedom walk — from every source to every destination, `nextHop` terminates within N hops.
- [ ] T4b, T5, T5b, T6, T10 pass.
- [ ] `hash()` excludes routing: mutating `world.routing` directly leaves the hash unchanged.
- [ ] `hashParts` localises a deliberate single-packet mutation to the `packets` component only.
- [ ] Healthy-traffic run produces **zero** age-based drops (guards against `packetMaxAge` set too low).
- [ ] `routing` is an `Int16Array`; `createWorld` asserts `nodeCount <= 32767`.
- [ ] A full 500-destination routing sweep is measured and logged. Expect 5–10 ms; above 30 ms means a heap crept in.
- [ ] 2,000-tick run at target scale (500 nodes, 2,000 links, 10,000 packet pool) completes; steady-state tick cost **logged**, not CI-enforced.
- [ ] Zero allocations in steady-state `tick`. `grep -r "\.shift(" src/sim/` returns nothing. No `Packet` object is allocated in `tick`.
- [ ] Steady-state tick cost is **recorded in the phase output** for Phase 2.

### Definition of Done

All seven tests green, all eleven acceptance boxes ticked, tick cost recorded. `src/sim/` imports nothing outside `src/sim/`.

---

## Phase 2 — Time Machine

**Objective.** Record, seek, replay, and branch-on-edit. Still headless.

**Dependencies.** Phase 1 complete, **including the recorded tick cost** — the first task consumes it.

**Complexity.** L

### Tasks, in order

1. **Derive K.** `K = floor(targetSeekMs / measuredTickMs)` with a 250 ms target. At 4 ms per tick this gives K ≈ 60. Record K and the measurement behind it. Do **not** ship a placeholder.
2. **`sim/serialize.ts`** — `serialize(world): Uint8Array`, `deserialize(bytes, config): World`.
   - Emit **all** state as binary columns: packets, nodes, links. Not JSON. The §6.5 ladder is sized on this.
   - Truncate packet columns at `highWater`, plus an active mask.
   - Emit each node ring queue in **logical order**, head first, `queueCount` entries. Restore with `queueHead = 0`.
   - Omit `routing`, `adjacency`, `config`. On restore, set `routingDirty = true`, rebuild `adjacency` from `links`, take `config` from the store.
   - Rebuild `freeList` in **ascending index order**.
   - Lead the byte stream with a header carrying a format version and the packet field count. Reject a mismatch; do not decode misaligned columns.
3. **Write `serialize.test.ts` (T3).**
4. **`timeMachine/eventLog.ts`** — `append` throws when `e.tick <= world.tick`. `eventsAt` returns a **shared frozen empty array** when nothing is scheduled.
5. **`timeMachine/snapshots.ts`** — budgeted store with the banded ladder. Band spacings K, 4K, 16K and per-band counts (32 each) are named constants at the top of this file. Tick-0 is pinned and never evicted. Expose `windowStart()`, `fastWindowStart()`, `bytesUsed()`.
6. **`timeMachine/timeline.ts`** — `seek(target, observer?)` per §6.3, returning a **new** `World`. `onTick` captures on the K boundary.
7. **Write `timeline.test.ts` (T2, T2b, branching).**

### Required tests

| ID | File | Asserts |
|---|---|---|
| T2 | `timeline.test.ts` | 1,500-tick chaos-laced run; seek to ≥10 assorted ticks including 0 and the last; restored hash equals recorded hash |
| T2b | `timeline.test.ts` | Events injected at arbitrary live moments replay to per-tick-identical hashes; `append` throws on a past tick |
| T3 | `serialize.test.ts` | Round-trip hash-equal; ticks-after-roundtrip match a never-serialized twin; routing, adjacency and config absent from the stream and correctly reconstituted; corrupted header rejected; `freeList` ascending |

### Acceptance criteria

- [ ] T2, T2b, T3 pass.
- [ ] Seek to any tick in **band A** (`>= fastWindowStart()`) completes ≤250 ms at the derived K. K, the measurement, and per-band spans are recorded in the phase output.
- [ ] Band B seeks ≤1 s, band C ≤4 s; total retained span exceeds 20 minutes inside the 64 MB budget.
- [ ] Seeks older than `windowStart()` replay from the pinned tick-0 snapshot, set `status = 'seeking'`, report progress, and never block the render loop.
- [ ] `bytesUsed()` never exceeds `snapshotBudgetBytes`; tick-0 is never evicted; `windowStart()` advances as snapshots drop.
- [ ] Measured snapshot size is within ~20% of the ~600 KB all-binary estimate. Capture is sub-millisecond, with no visible hitch over a 5-minute run.
- [ ] A tick with no scheduled events allocates nothing.
- [ ] Branch test: seek back, inject, resume; future truncated; the branched timeline is itself deterministic.

### Definition of Done

Three tests green, eight acceptance boxes ticked, K recorded. `timeMachine/` imports nothing from `chaos/`.

---

## Phase 3 — Chaos Engine

**Objective.** Failure vocabulary, seeded scenarios, the emergent cascade rule, and incident detection. Still headless.

**Dependencies.** Phases 1 and 2.

**Complexity.** M

### Tasks, in order

1. **`chaos/chaosEvents.ts`** — pure constructors, all returning `SimEvent[]`: `nodeFail`, `nodeRecover`, `linkDown`, `linkUp`, `linkDegrade`, `trafficBurst`, `regionOutage`.
2. **Cascade rule in `sim/packets.ts`** (tick step 6) — a link whose `utilAB` **or** `utilBA` exceeds 0.95 for M ticks flips itself to degraded, halving capacity **in both directions**. This is simulation physics and belongs in `sim/`, never in `chaos/`.
3. **Write `chaos.test.ts` (T7).**
4. **`chaos/scenarios.ts`** — `random-chaos`, `cascade-primer`, `rush-hour`. Each uses **its own PRNG instance**, never the world's — scenario generation must not perturb simulation randomness.
5. **`chaos/incidents.ts`** — `IncidentDetector` with `onTick`, `reset`, and a readonly `incidents` array. Three blunt rules only: outage, sustained per-direction utilization above 0.9, drop-rate spike. Ids derived from `(startTick, kindOrdinal, primarySubjectId)` — **never a counter**.
6. **Write `incidents.test.ts` (T8).**

### Required tests

| ID | File | Asserts |
|---|---|---|
| T7 | `chaos.test.ts` | Every constructor produces events `applyEvent` consumes with visible effect; cascade self-degrade fires at exactly tick M; a crafted topology shows a 2-deep cascade, hash-verified across two runs |
| T8 | `incidents.test.ts` | Open and close ticks on a scripted sequence; correlated failures merge into one cascade; after `reset()` plus seek-with-observer the rebuilt list matches live **including id values** |

### Acceptance criteria

- [ ] T7 and T8 pass.
- [ ] `cascade-primer` reliably produces a cascade incident.
- [ ] `random-chaos` with a fixed seed produces an identical event list every run.
- [ ] Scenario generation does not perturb `world.rngState` — a run with a scenario loaded but no events fired hashes identically to one without.

### Definition of Done

Two tests green, four acceptance boxes ticked. Cascade constants are named, in one block, with generous test margins so tuning does not churn tests.

---

## Phase 4 — Rendering

**Objective.** The simulation on screen: instanced nodes, half-segment links, point-sprite packets, interpolated motion, the neon look, node picking. The first visible phase.

**Dependencies.** Phases 1 through 3.

**Complexity.** L

### Tasks, in order

1. **`engine/bridge.ts`** — `RenderBuffers` and `fillBuffers` per §8.1. Compute packet xyz from link endpoints, `fromNode`, and `progressTicks / effectiveLatency`. Write `packetSize[i] = 0` for unoccupied slots. Copy `packetCount` from `PacketPool.highWater`. `linkUtil` carries two entries per link, AB then BA.
2. **Write `bridge.test.ts` (T9).**
3. **`engine/simController.ts`** — accumulator loop, no UI yet. The constructor is the sole owner of World, EventLog, SnapshotStore, Timeline and IncidentDetector, in the fixed order: `createWorld`, EventLog, `SnapshotStore(budget)`, `Timeline(log, snapshots)`, IncidentDetector, capture pinned tick-0, fill **both** render buffers.
   - `inject(e)` stamps `e.tick = world.tick + 1`, appends to the log, and does **not** call `applyEvent`.
   - `seek(t)` calls `detector.reset()`, then `timeline.seek(t, detector.onTick)`, then **replaces** its World reference wholesale.
   - After any seek, fill both buffers and reset alpha to 0.
   - `fillBuffers` runs at most twice per rendered frame, only for the final two ticks of an accumulator batch.
4. **`render/Scene.tsx`, `Nodes.tsx`, `Links.tsx`** — static world visible first. Node geometry `IcosahedronGeometry(r, 1)` or lower, never stock `SphereGeometry`. Links draw as two half-segments per link, endpoint to midpoint and midpoint to endpoint, coloured by direction.
5. **`render/Packets.tsx` and `useSimFrame.ts`** — point sprites. Two `InstancedBufferAttribute` arrays `aPrev` and `aCurr`, three floats each. **Never a `Matrix4`.** The vertex shader computes `mix(aPrev, aCurr, uAlpha)`. `useFrame` writes **only** `uAlpha` for packets. Attributes upload on tick, not on frame.
6. Status and utilization colouring; link colours refresh at tick rate, not frame rate.
7. Node picking by raycast against the nodes `InstancedMesh`, mapping `instanceId` to `NodeId`, writing to `uiStore`.

### Required tests

| ID | File | Asserts |
|---|---|---|
| T9 | `bridge.test.ts` | Packet xyz correct at both endpoints of a link traversal; `packetSize` zero for unoccupied slots; `packetCount` equals the high-water mark |

### Acceptance criteria

- [ ] T9 passes.
- [ ] Target scale renders at 60 fps on a mid-range GPU **at 1x speed**; exactly 3 scene draw calls via `renderer.info`.
- [ ] `renderer.info.render.triangles` under ~50k at target scale.
- [ ] No `Matrix4` is composed per packet; the `useFrame` packet path writes only `uAlpha`.
- [ ] Node geometry is 80 triangles per instance or fewer.
- [ ] `InstancedMesh.count` tracks the high-water mark; unoccupied slots render at zero size; buffers stay slot-indexed with **no compaction**.
- [ ] At 4x speed, `fillBuffers` is called at most twice per frame — instrument a per-frame counter in the dev HUD.
- [ ] fps at 2x and 4x is measured and recorded; degradation above 2x is expected and feeds the §11 item 6 gate.
- [ ] Packets glide smoothly at 0.5x speed.
- [ ] **Scrubbing produces no cross-screen streaking** — both buffers hold the restored tick and alpha is 0.
- [ ] Links render as two independently coloured halves; saturating one direction colours only that half.
- [ ] Injecting a node failure produces a visible reroute and congestion shift **on the tick after injection**.
- [ ] Clicking a node selects it; clicking empty space deselects.
- [ ] No React re-renders during steady-state running, verified once with the React DevTools profiler.

### Definition of Done

T9 green, fourteen acceptance boxes ticked, 2x and 4x fps recorded. `render/` never touches `World`.

---

## Phase 5 — UI and State

**Objective.** Control the simulation: transport, timeline scrubbing, chaos injection, inspector, incident feed.

**Dependencies.** Phases 1 through 4.

**Complexity.** M

### Tasks, in order

1. **`state/simStore.ts` and `state/uiStore.ts`** per §9.1. `simStore` gains `init(controller)`. Use `import type` for `SimController` — a value import is a lint failure. Any action called before `init` **throws**; it must never no-op silently.
2. **`App.tsx`** constructs the controller and calls `simStore.init(controller)` **before rendering any panel**.
3. **`ui/ControlBar.tsx`** — play, pause, speed 0.5x to 4x, single step.
4. **`ui/TimelineScrubber.tsx`** — three zones from `fastWindowStart()` and `windowStart()`: band A fast, bands B and C slower, pre-window history. Throttle seeks to 10 Hz, coalescing to the latest target.
5. **Chaos controls** — fail selected node, degrade selected link, region outage at selection, traffic burst; a scenario dropdown.
6. **`ui/Inspector.tsx`** — node detail, or link detail with utilization **per direction**, capacity, and integer latency. Packet detail through `readPacket`; never hold a pool reference.
7. **`ui/IncidentFeed.tsx`** — live list; clicking an incident seeks to its `startTick`.

### Required tests

One unit test: an action called before `init` throws. No component tests — see RFC §10.

### Acceptance criteria

- [ ] Play, pause, speed and single-step all work; the tick counter advances smoothly at 4 Hz updates or slower.
- [ ] Scrubber: dragging within band A restores in 250 ms or less; release resumes from there; scrubbing during a live run pauses first.
- [ ] The scrubber renders three zones; dragging into a slower zone shows the seeking state with progress rather than freezing.
- [ ] Editing the past truncates and rebuilds the timeline; scrubber extent updates.
- [ ] All four chaos controls work; the scenario dropdown loads and schedules events.
- [ ] Inspector updates at 4 Hz and shows per-direction link utilization.
- [ ] Incident feed lists live; clicking seeks. The click still resolves after an intervening seek rebuilt the list, because ids are stable.
- [ ] `simStore.init(controller)` is called exactly once from `App.tsx`; a unit test asserts a pre-init action throws.
- [ ] Plain CSS. No component library added.

### Definition of Done

Nine acceptance boxes ticked. `state/` contains no value import of `engine/`.

---

## Phase 6 — Performance Hardening

**Objective.** Hold the frame budget at target scale under worst case. **Measurement-gated: build only what the gates demand.**

**Dependencies.** Phases 1 through 5 complete and visually correct.

**Complexity.** M if only staging is needed, L if the worker is built, possibly zero.

### Tasks, in order

1. **Measure first.** Build the dev HUD: tick p95, `fillBuffers` time, draw calls, fps. Run `cascade-primer` at target scale.
2. **Gate check, staged routing.** Trip condition: a topology event causes recompute stutter above ~30 ms. With the bucket queue this is **not expected to trip**. If it does not trip, skip. If it does, compute 100 destinations per tick into a shadow table and swap when complete.
3. **Gate check, Web Worker.** Trip condition: main-thread tick p95 above 4 ms at target scale, **or** 60 fps not held at 4x speed. If neither trips, skip the worker entirely and stop here.
4. **If the worker is built:** create `engine/workerProtocol.ts` and `engine/simWorker.ts`.
   - **Three** rotating transferable buffer sets, never two. The main thread holds prev and curr while the worker writes the third.
   - The worker posts one frame message **per tick**, 30 Hz or slower. It has no frame clock.
   - `useFrame` tolerates a frame with no new buffer, and checks for a neutered buffer before reading.
   - Stats and incidents throttle to 4 Hz.
   - The inspect request and response carry Inspector packet detail, since `readPacket` cannot cross the boundary.
   - The log and snapshots live **inside** the worker, so there is one owner. Seeks serialize through the message queue, coalescing, answered with a seeked message.
   - The `SimController` public surface is unchanged; callers cannot tell which mode is live.

### Required tests

The full existing suite, re-run **through the worker protocol** if the worker is built. No new test files.

### Acceptance criteria

- [ ] Dev HUD shows tick p95, `fillBuffers` time, draw calls, fps.
- [ ] Worst case, `cascade-primer` at target scale, holds 55 fps or better **at 1x speed**.
- [ ] If the worker is built: 60 fps at 4x, the outcome the gate exists to buy.
- [ ] If the worker is built: T1, T2 and T2b pass identically through the worker protocol, producing the same hashes as direct mode.
- [ ] If the worker is built: three buffer sets rotate correctly. No frame reads a neutered buffer, no packet lerps from a stale tick. Frame messages at 30 Hz or slower, stats at 4 Hz or slower.
- [ ] If staging is built: a topology event causes no frame above 20 ms.
- [ ] **Any gate that did not trip is recorded as not tripped, with its measurement.** Skipping is a valid, documented outcome.

### Definition of Done

Gates measured and recorded. Every gated item either built and green, or documented as untripped with its number.

---

## Final gate — before declaring v1 complete

- [ ] Every phase Definition of Done is green.
- [ ] CI merge gate, T1 plus T2 plus T2b, passes on a clean checkout.
- [ ] All thirteen test suites pass.
- [ ] `sim/` imports nothing outside `sim/`; `timeMachine/` imports nothing from `chaos/`; `state/` value-imports nothing from `engine/`.
- [ ] The six §13 invariants hold, verified by inspection against the final source.
- [ ] Recorded measurements exist for: tick cost, K and per-band spans, snapshot size, routing sweep time, triangle count, fps at 1x, 2x and 4x, and both Phase 6 gates.
