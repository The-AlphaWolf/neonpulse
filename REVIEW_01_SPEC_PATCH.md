# NEONPULSE — Design Review #1

**Target:** IMPLEMENTATION_SPEC.md v1.0
**Type:** Principal Engineer design review, pre-implementation
**Form:** Patch. Apply the listed edits; do not regenerate the spec.
**Verdict:** Approve with mandatory changes. Must Fix items block Phase 1.

---

## 1. Executive Summary

The architecture is sound in its core bet: a pure, fixed-tick, event-sourced simulation with rendering strictly downstream of it. That bet buys the Time Machine almost for free and makes the highest-risk subsystem testable headless. Decisions D1–D7 should stand unchanged, and the phase ordering (headless correctness before pixels) is right.

The spec is not, however, implementable as written. Six defects are critical:

- **Two internal contradictions.** §6.3's seek loop never invokes the incident detector that §7.4 claims runs during replay. §2.3's dependency table forbids the `state/ → engine/` import that §9.1 requires.
- **An unachievable acceptance criterion.** §12.2 demands ≤250 ms seek anywhere in a 20-minute session; the §6.5 snapshot ring covers 6.7 minutes. Seeks outside it cost tens of seconds.
- **An undefined event/tick ordering** that will make live behavior and replayed behavior diverge — the exact failure the whole architecture exists to prevent.
- **Unspecified Dijkstra tie-breaking**, which permits forwarding loops between independently-computed per-source routing tables.
- **Two unbounded packet-pool leaks** (queue-stranded packets never age out; failed nodes never flush their queues) that kill any long-running session.

Beyond those, the strongest single improvement is a deletion: `routing` is derived state and does not belong in snapshots (P5). Removing it cuts snapshot size roughly 60–70%, removes a periodic multi-millisecond serialization hitch, and eliminates a class of "snapshot disagrees with topology" bugs. It is also a prerequisite for P6.

Scope discipline held: 5 recommendations were considered and **rejected** as scope creep (§6). No new modules are proposed. Every accepted change is a constraint, a deletion, or a few lines — the vision is unchanged.

**Counts:** 🚨 6 Must Fix · ⚠️ 9 Should Fix · 💡 5 Nice-to-Have · ❌ 5 Rejected

---

## 2. 🚨 Must Fix

### P1 — Event application order is undefined; live and replay will diverge

| | |
|---|---|
| **Section** | §5.2 (tick algorithm), §6.2 (`EventLog.append`), §6.3 (seek loop) |
| **Impact** | **Critical** |

**Original design decision.** §6.2 states appended events "must be ≥ current tick". §6.3 applies events for `world.tick + 1` immediately before calling `tick(world)`. §12.4 gives `SimController.inject(e)` as "append to log + applyEvent live", with no stated tick stamp.

**Recommended replacement.** Make the ordering normative and identical on both paths:

1. §6.2 — change the `append` contract to: *"`e.tick` MUST be `> world.tick`. Appending an event at or before the current tick is a programming error and MUST throw — that tick is already computed and cannot be re-derived."*
2. §12.4 — change `inject(e)` to: *"stamps `e.tick = world.tick + 1`, appends to the log, and does **not** call `applyEvent` directly. Events take effect exclusively at the top of the tick loop."*
3. §5.2 — insert a new **step 0** before `world.tick++`: `for e of log.eventsAt(world.tick + 1): applyEvent(world, e)`. The sim's `tick()` stays pure by taking the events array as an argument: `tick(world, events: SimEvent[])`. Update §5.1's signature accordingly.

**Reasoning.** Today, a live injection mutates the world at an arbitrary point inside the current tick (whenever the click lands), while replay applies it cleanly before the next tick. Same log, two different worlds — the Time Machine silently lies, which invariant §13.4 exists to forbid. Routing events are the worst case: a live `node:fail` landing after step 5b affects packets one tick later than replay does. This is the single highest-probability source of "replay hash mismatch" debugging misery, and it is invisible until Phase 2.

**Tradeoff.** `tick()` gains a parameter, so the sim now knows events arrive in batches — a marginal loss of API minimalism. Injection also becomes one tick "laggy" (≤33 ms), which is imperceptible. Both are trivial against provable live/replay equivalence.

---

### P2 — Unspecified Dijkstra tie-breaking permits forwarding loops

| | |
|---|---|
| **Section** | §5.1 (`recomputeRouting`), §5.3 (rationale) |
| **Impact** | **Critical** |

**Original design decision.** "Dijkstra from every node; weight = baseLatency × status penalty". `routing[src * N + dst]` is filled from each source's own shortest-path tree.

**Recommended replacement.** Compute **one shortest-path tree per destination**, not per source, and fill the table by column:

> `recomputeRouting` MUST run Dijkstra once per destination `d` over the undirected graph, then set `routing[v * N + d] = parent(v)` in `d`'s tree for every `v`. Ties (equal path cost) MUST break toward the **lower neighbor NodeId**; the priority queue MUST break equal-key ties by lower NodeId.

**Reasoning.** Forwarding is hop-by-hop: a packet at intermediate node `v` consults `v`'s row, not its source's. Per-source trees only agree with each other if tie-breaking is globally consistent, and the spec never specifies any. Two equal-cost paths — common on a grid topology, and made common on any topology once `link:degrade` quantizes weights — let `src`'s tree pick path A while `v`'s tree picks a path back through `src`. That is a routing loop. It will not crash; packets will circle until TTL, surfacing as an unexplained TTL-drop baseline that looks like a congestion bug. Destination-rooted trees make loop-freedom **structural** — all nodes read the same tree by construction — at identical cost (N Dijkstra runs either way).

**Tradeoff.** Column-major writes are slightly less cache-friendly than row-major. Irrelevant at N=500 against a whole eliminated bug class.

---

### P3 — Two unbounded packet-pool leaks

| | |
|---|---|
| **Section** | §5.2 (step 5b), §4.2 (`SimConfig`), §4.4 |
| **Impact** | **Critical** |

**Original design decision.** TTL is expressed in hops and is checked only on arrival (§5.2 step 5c). Nothing defines what happens to packets already queued at a node when that node fails.

**Recommended replacement.**

1. Add `packetMaxAge: Tick` to `SimConfig` (§4.2). In §5.2 step 5b, before the next-hop lookup: *"if `world.tick - p.bornAt > config.packetMaxAge` → drop('ttl')"*.
2. In §5.1/§5.3, specify `applyEvent` semantics for `node:fail`: *"MUST drain the node's queue, dropping every packet with `dropReason='node-down'`, and free each slot."* Same for both endpoints' in-flight packets on `link:down`.

**Reasoning.** Hop-count TTL only decrements on movement, so a packet that never moves never expires. Both leak paths are not edge cases — they are the demo's headline scenarios. A saturated downstream link means upstream queues stop draining permanently; those packets hold pool slots forever. A failed node strands its entire queue. Once the 10,000-slot pool fills with immortal packets, `allocPacket` returns −1, traffic generation silently stops, and the network appears to "heal" into stillness. Conservation test T5 still passes throughout — the packets are correctly counted as `queued` — so the leak passes CI and only appears after minutes of runtime, which is exactly when a Time Machine demo is being shown.

**Tradeoff.** One extra config knob and one comparison per dequeue. `packetMaxAge` needs tuning (start at ~10× `packetTtl` × mean hop latency) so it never fires in healthy traffic and reads as a genuine timeout under collapse.

---

### P4 — §6.3 and §7.4 contradict each other on incident detection during replay

| | |
|---|---|
| **Section** | §6.3 (seek algorithm), §7.4 (detector rationale) |
| **Impact** | **Critical** |

**Original design decision.** §7.4: "During a seek/replay the controller re-runs the detector, so the incident feed always matches the visible timeline position." §6.3's seek loop calls only `applyEvent` and `tick` — the detector is never invoked.

**Recommended replacement.** §6.3's loop is a `sim`-level primitive and MUST stay detector-free (`timeMachine/` may not depend on `chaos/` under §2.3). Resolve at the controller instead. Rewrite §6.2's `Timeline.seek` contract as *"restores and fast-forwards the world; invokes an optional per-tick observer callback"*, add the observer parameter, and state in §7.4 and §12.4:

> `SimController.seek(t)` MUST call `detector.reset()` before `timeline.seek(...)` and pass `detector.onTick` as the replay observer, so the incident list is rebuilt over the replayed range.

**Reasoning.** As written, an implementer following §6.3 produces a seek that leaves the incident feed showing the pre-seek future — incidents that have not "happened yet" at the scrubbed position, with `startTick` values ahead of the current tick. The Phase 3 acceptance criterion "after `reset()` + replay, incident list matches the live run's list" is untestable because nothing calls the detector during replay. A callback keeps the layering intact without inverting the dependency.

**Tradeoff.** `seek` gains an optional parameter and replay does slightly more work per tick. The alternative — snapshotting incidents into `World` — contradicts §4.9's deliberate choice to keep derived state out of world state, and would inflate every snapshot.

---

### P5 — `routing` is derived state and must not be snapshotted

| | |
|---|---|
| **Section** | §4.6 (`World.routing`), §6.5 (snapshot sizing), §12.2 (risk note) |
| **Impact** | **Critical** (prerequisite for P6) |

**Original design decision.** `routing: Int32Array` (N² = 250,000 entries) lives in `World` and is serialized into every snapshot as a plain number array, with a deferral note to base64-encode later if capture cost is measured.

**Recommended replacement.** Exclude `routing` from `serialize`. On `deserialize`, set `routingDirty = true` and let the first tick rebuild it. Delete the base64 `ponytail:` deferral in §12.2 — it optimizes a payload that should not exist. Keep `routing` in `World` (it is a live cache; that is correct).

**Reasoning.** `routing` is a pure function of topology plus node/link status, all of which the snapshot already contains. Serializing it stores a derived value that can never disagree with its inputs — until it does, at which point you have a snapshot that replays into a different world than the live run produced. Concretely, it is also the dominant cost: ~250k integers is roughly 1.5 MB of the snapshot's ~2 MB and 5–15 ms of blocking `JSON.stringify` every 300 ticks — a periodic frame hitch every 10 seconds of a 60 fps demo. Recomputation costs one Dijkstra sweep (10–30 ms) per *seek*, where it is noise against the up-to-300 ticks of re-simulation already happening.

**Tradeoff.** Every seek pays a routing rebuild even when seeking one tick. Bounded, off the render-critical path, and it strictly increases correctness confidence. Snapshot memory drops enough to make P6 solvable.

---

### P6 — The ≤250 ms seek acceptance criterion is arithmetically impossible

| | |
|---|---|
| **Section** | §6.5 (ring buffer), §12.2 (acceptance criteria) |
| **Impact** | **Critical** |

**Original design decision.** §6.5: keep ~40 snapshots at K=300 plus a pinned tick-0 snapshot; "seeks earlier than the ring replay from tick 0." §12.2: "Seek to any tick in a 20-minute session ≤ 250 ms."

**Recommended replacement.**

1. Fix the arithmetic in §6.5. State it plainly: *40 snapshots × K=300 = 12,000 ticks ≈ 6.7 minutes of covered history at 30 tps.*
2. Replace fixed snapshot count with an explicit **memory budget** — `snapshotBudgetBytes`, default 64 MB — evicting oldest-first while pinning tick 0. Post-P5 a snapshot is roughly 400–700 KB, giving ~100–150 snapshots ≈ 8–12 minutes.
3. Rewrite the §12.2 criterion to what the design actually delivers: *"Seek to any tick **within the retained snapshot window** completes ≤ 250 ms. Seeks older than the window fall back to replay from tick 0, MUST report progress through `status: 'seeking'`, and MUST NOT block the render loop."*

**Reasoning.** A 20-minute session is 36,000 ticks. Seeking to tick 30,000 with a 12,000-tick ring means replaying 30,000 ticks from zero — at ~2–4 ms per tick that is **60–120 seconds**, three orders of magnitude past the stated criterion, on the main thread, with the UI frozen. Shipping a criterion the design cannot meet guarantees either a failed Phase 2 sign-off or, worse, a silent redefinition of "any tick" during implementation. A memory budget is also the honest knob: snapshot size scales with live packet count, so a fixed count gives unpredictable memory while a fixed budget gives predictable memory and variable history depth.

**Tradeoff.** History depth becomes a function of runtime load rather than a constant, and deep seeks are explicitly slow. Both are honest. The exponential retention ladder (P16) buys unbounded depth later if it proves necessary — but it is not needed to ship.

---

## 3. ⚠️ Should Fix

### P7 — Ascending node iteration systematically starves high-id nodes

| | |
|---|---|
| **Section** | §5.2 (step 5b), §5.3 |
| **Impact** | **Important** |

**Original.** "for each node (ascending id): dequeue up to node capacity" — with shared per-link `admittedThisTick` capacity.

**Replacement.** Keep ascending order as the determinism rule but rotate the starting offset: iterate `i` from 0 to N−1 visiting node `(world.tick + i) % N`. Amend §5.3's rationale: the requirement is a *deterministic, tick-derived* order — not a *constant* one.

**Reasoning.** Under saturation, low-id nodes claim shared link capacity every tick before high-id nodes ever run. Node 3 always transmits, node 499 never does. That is a fairness artifact masquerading as a routing result, and it will be visible on screen as permanently dark regions of the graph. Tick-rotation is one expression, fully deterministic, and removes the bias.

**Tradeoff.** Marginally worse cache locality on the node sweep. Nothing else; determinism is untouched because the order is a pure function of `world.tick`.

---

### P8 — Replace float `linkProgress` accumulation with an integer counter

| | |
|---|---|
| **Section** | §4.4 (`Packet.linkProgress`), §5.2 (step 5c), §8.1 |
| **Impact** | **Important** |

**Original.** `linkProgress: number` (0..1), advanced by `linkProgress += 1 / effectiveLatency`, arriving when `>= 1`.

**Replacement.** `progressTicks: number` (integer), incremented by 1 per tick, arriving when `progressTicks >= effectiveLatency(link)`. The bridge (§8.1) computes the render fraction as `progressTicks / effectiveLatency` — floats stay on the render side, where they are harmless.

**Reasoning.** Repeated addition of `1/3` reaches 0.99999… not 1.0, so a 3-tick link silently takes 4 ticks; a 7-tick link may or may not, depending on the value. Deterministic, but wrong, and the error varies per latency value — a debugging trap when measured latency does not match configured latency. The integer form is exact, faster, removes float accumulation from the hottest loop in the sim, and shrinks the surface P10 has to defend. It is strictly less code.

**Tradeoff.** `effectiveLatency` must be recomputed at each arrival check rather than once at admission — a few arithmetic ops per in-flight packet per tick. Worth it, and it also makes mid-flight `link:degrade` affect packets already on the wire, which is more physically honest than the current design.

---

### P9 — Serialize only active packets

| | |
|---|---|
| **Section** | §4.6, §6.5 |
| **Impact** | **Important** |

**Original.** `packets: Packet[]` — the entire 10,000-slot pool — is serialized wholesale.

**Replacement.** `serialize` MUST emit only packets whose status is not `'pooled'`, each with its slot index. `deserialize` MUST allocate the full pool, restore occupied slots, and rebuild `freeList` in ascending index order.

**Reasoning.** In typical states most of the pool is free slots holding stale garbage from previous lives (`dropReason`, `bornAt`, `diedAt` from a packet that died minutes ago). Serializing them wastes the majority of what remains of the snapshot after P5 and makes hash comparison noisy for no semantic gain. Rebuilding `freeList` deterministically (ascending) is required — restoring a *permuted* free list would change future allocation order and break replay.

**Tradeoff.** `freeList` order after a seek differs from the live run's order (which reflects free history, not index order). Since `PacketId` has no semantic meaning, this changes only which slot a future packet lands in — but it **does** change the hash. Therefore this fix requires `hash()` (P11) to exclude pooled slots and to hash the free list as a *set size*, not a sequence. Make that explicit in §10 or replay equivalence (T2) will fail on a false positive.

---

### P10 — Constrain simulation arithmetic to exactly-specified operations

| | |
|---|---|
| **Section** | §4.9, §5.3 (float determinism claim) |
| **Impact** | **Important** |

**Original.** "Floats are deterministic when the operation sequence is identical, which fixed-tick guarantees."

**Replacement.** Narrow the claim and make it a rule: *"Simulation arithmetic MUST use only `+`, `−`, `×`, `÷`, and `Math.sqrt`, which IEEE-754 specifies exactly. Transcendentals (`Math.sin/cos/pow/exp`) are permitted only in topology layout, and any simulation-relevant value derived from them (notably `baseLatency`) MUST be quantized to an integer before entering `World`."*

**Reasoning.** The current claim is true within one engine build and false across them — ECMAScript does not specify transcendental precision, so V8 and JavaScriptCore disagree in the last bits. Layout almost certainly uses `sin`/`cos`, and if `baseLatency` derives from inter-node distance, node positions feed straight into routing weights and packet timing. Hashes then differ across browsers. Nothing in v1 shares sessions across machines, so this is not critical today — but it is the difference between "seed X reproduces this cascade" being a fact and being a fact only on your laptop. Integer latencies are simpler anyway and pair naturally with P8.

**Tradeoff.** Quantized latencies coarsen the topology's variety (fewer distinct path costs), which slightly increases equal-cost ties — already handled deterministically by P2's tie-break rule.

---

### P11 — `hash()` must localize divergence and exclude non-semantic state

| | |
|---|---|
| **Section** | §10 (T1/T2/T3), §5.1 |
| **Impact** | **Important** |

**Original.** `hash.ts` — "deterministic FNV-1a hash of world state (test oracle)". Single number.

**Replacement.** Specify the covered set and the debug form:

> `hash(world)` MUST cover: `tick`, `rngState`, every node's status/queue contents/counters, every link's status/utilization/counters, all **non-pooled** packets, `activeBursts`, and `stats`. It MUST exclude `routing` (derived, per P5) and pooled slot contents (garbage, per P9); `freeList` contributes only its length.
> `hashParts(world)` MUST return the same components separately (`{ meta, nodes, links, packets, stats }`) and is what T1/T2 assert on.

**Reasoning.** A single 32-bit number tells you *that* two runs diverged and nothing else. Determinism failure is this project's designated highest risk (§12.1) and its most common form is a one-field, one-tick divergence somewhere in 10,000 packets. Component hashes turn a multi-hour bisect into "packets diverged at tick 1,431, nodes did not". The cost is a few lines in the file that already exists. The exclusion list is not optional — without it, P5 and P9 make T2 fail on differences that carry no meaning.

**Tradeoff.** A hash that excludes state can, in principle, hide a real bug in the excluded state. Mitigated because both exclusions are provably derived or provably garbage, and `routing` is independently covered by T4.

---

### P12 — Refill both render buffers after a seek

| | |
|---|---|
| **Section** | §8.1, §8.2, §12.4 acceptance |
| **Impact** | **Important** |

**Original.** `packetPos: [Float32Array, Float32Array]` double-buffered for interpolation; `fillBuffers` swaps then writes.

**Replacement.** Add to §8.1: *"After a seek, `fillBuffers` MUST be invoked such that both buffers hold the restored tick's positions (write, swap, write), and the controller MUST reset interpolation alpha to 0."* Add a §12.4 acceptance checkbox: *"Scrubbing produces no cross-screen packet streaking."*

**Reasoning.** After a seek, the "previous" buffer still holds positions from the pre-seek tick — potentially minutes away in simulation time. The first frame lerps every packet from its old position to its restored one, drawing 10,000 packets streaking across the entire graph. This happens on *every scrub*, i.e. the flagship feature's most-used interaction, and it will read as a rendering bug rather than a two-line initialization bug.

**Tradeoff.** One redundant buffer fill per seek (~1 ms). None else.

---

### P13 — The frame budget ignores the speed multiplier

| | |
|---|---|
| **Section** | §11 (frame budget), §12.6 acceptance |
| **Impact** | **Important** |

**Original.** Budget: tick ≤4 ms, fillBuffers ≤1 ms, useFrame ≤2 ms, render ≤6 ms. Spiral guard caps ticks-per-frame at 4.

**Replacement.** State the budget's scope: *"The frame budget applies at 1× speed (≈0.5 ticks/frame at 30 tps / 60 fps). At 4× speed steady state is 2 ticks/frame, consuming ~8 ms of the 16.6 ms frame; **fps degradation above 2× is by design** while the sim runs on the main thread. Restoring 60 fps at 4× is an explicit trigger for the §11 item 6 worker gate."*

**Reasoning.** The budget's four line items sum to 13 ms of a 16.6 ms frame with one tick per frame. At 4× that becomes 4 ticks in the spiral-guard worst case — 16 ms of ticking alone, before rendering. Phase 6's "≥55 fps worst case" acceptance is silently unachievable at high speed without the worker, and an implementer will discover this only at the end. Better to state the cliff now and let it be the thing that legitimately trips the gate.

**Tradeoff.** Admits up front that the headline "4× speed" feature is not 60 fps in direct mode. Honest, and it converts P13 into the strongest evidence for whether Phase 6's worker is actually needed.

---

### P14 — §2.3's dependency table contradicts §9.1

| | |
|---|---|
| **Section** | §2.3 (dependency rules), §9.1, §12.5 risk |
| **Impact** | **Minor** (contradiction, trivial fix) |

**Original.** §2.3 allows `state/` to import from `sim/` (types only). §9.1 requires `simStore` actions to "delegate to `SimController`". §12.5 acknowledges the tension only as a *risk*.

**Replacement.** Make the table state the actual rule: *"`state/` — `sim/` (types only). MUST NOT import `engine/` at module scope; the controller is injected once via a `simStore.init(controller)` action called from `App.tsx`."* Delete the corresponding §12.5 risk entry, now that the rule is specified rather than warned about.

**Reasoning.** A dependency table that the spec's own state design violates gets ignored wholesale, taking the far more important `sim/` boundary rules with it. Rules must be true to be enforceable. The `init()` injection is already the chosen answer in §12.5 — promote it from advice to specification.

**Tradeoff.** Store actions can be invoked before `init()`; they should throw a clear error rather than no-op silently.

---

### P15 — `Timeline.seek` has a confused mutate-or-return contract

| | |
|---|---|
| **Section** | §6.2, §6.3, §12.4 |
| **Impact** | **Minor** |

**Original.** `seek(world: World, target: Tick): World` — takes a world and returns a world, while §12.4's `SimController` owns the World and exposes `readonly buffers`.

**Replacement.** `seek(target: Tick): World` — the Timeline constructs the restored world from a snapshot and returns it; the passed-in world is unused and MUST be dropped. §12.4 must state: *"`SimController.seek` replaces its World reference wholesale; any component caching a World reference is a bug."*

**Reasoning.** The current signature implies in-place restoration, which is impossible — deserialization produces a new object graph. An implementer who assumes mutation will hold stale references in the controller, the detector, or the bridge, producing a UI that scrubs while the render keeps showing the old timeline. Deleting the unused parameter makes the ownership transfer unmissable.

**Tradeoff.** None; strictly a smaller API.

---

## 4. 💡 Nice-to-Have

### P16 — Exponential snapshot retention ladder
**§6.5.** Instead of uniform eviction under P6's budget, retain recent snapshots at K, older ones at 4K, oldest at 16K. Turns 100 snapshots into ~55 minutes of coverage at the same memory. **Reasoning:** decouples history depth from memory. **Tradeoff:** worst-case seek into the oldest band rises to ~16K ticks (seconds, not milliseconds) — which is why P6's honest criterion must land first. Build only if session length actually becomes a complaint. *Impact: Minor.*

### P17 — Directional link capacity
**§4.3, §5.2 step 5b.** `admittedThisTick` is a single shared counter for a bidirectional link, so opposing traffic competes for one budget and `utilization` cannot express directional congestion. Splitting into `admittedAB`/`admittedBA` is defensible physics and enables directional link coloring. **Tradeoff:** doubles link counters and complicates the utilization EMA and its shader mapping, for a visual nuance nobody requested. Shared-medium semantics are a legitimate model. **Reject unless directional coloring becomes a stated requirement.** *Impact: Minor.*

### P18 — Stable incident ids
**§4.8, §7.2.** `IncidentDetector.reset()` restarts the id counter, so ids are not stable across a seek — the §12.5 flow "click an incident → seek to its `startTick`" can re-render a list whose ids all changed underneath the click. Derive the id deterministically from `startTick` and kind ordinal instead of a counter. **Tradeoff:** two incidents of the same kind opening on the same tick would collide; add the primary subject id to the key. *Impact: Minor.*

### P19 — `WorldStats` is missing `queued`
**§4.6, §10 T5.** The conservation invariant is `spawned === delivered + dropped + inFlight + queued`, but `WorldStats` has no `queued` field, so T5 must recompute it by walking every node. Add the counter. **Tradeoff:** one more counter to maintain correctly — and if maintained wrongly, T5 validates the bug against itself. Have T5 assert the counter *against* a full walk once per run. *Impact: Minor.*

### P20 — State the AI boundary now, build no AI module
**§2.3, §13.** The spec has no AI subsystem and should not acquire one. But if AI-driven traffic or agent behavior is ever added, the boundary is non-obvious and getting it wrong destroys determinism silently. Add one line to §13: *"Any future AI/agent subsystem MUST read `World` read-only and influence the sim exclusively by emitting `SimEvent`s into the `EventLog` (invariant 4). It MUST NOT be invoked from inside `tick()`, and its own randomness MUST derive from a logged seed — never from wall-clock time or an unlogged model call."* **Tradeoff:** none; zero code. It costs one sentence and prevents the most likely future architecture violation. *Impact: Minor.*

---

## 5. Architectural Tradeoffs — Roll-Up

| # | Change | What we give up | Why it is worth it |
|---|---|---|---|
| P1 | Events applied only at top of tick; `tick(world, events)` | Sim API minimalism; ≤33 ms injection latency | The only way live and replay provably agree — invariant 13.4 |
| P2 | Destination-rooted SPTs + lowest-id tie-break | Column-major cache locality | Loop-freedom becomes structural, not accidental; same asymptotic cost |
| P3 | Age-based TTL + queue flush on failure | One config knob to tune; one comparison per dequeue | Removes two leaks that silently kill long sessions and pass CI |
| P4 | Detector runs via replay observer callback | `seek` gains a parameter; replay does more work | Fixes a spec contradiction; keeps `timeMachine/ ⊥ chaos/` layering |
| P5 | `routing` excluded from snapshots | Every seek pays one Dijkstra sweep | −60/70% snapshot size, no periodic serialization hitch, no derived-state drift |
| P6 | Memory-budgeted ring; criterion scoped to window | History depth varies with load; deep seeks are slow | Replaces an impossible acceptance criterion with an achievable one |
| P7 | Tick-rotated node iteration | Slight cache locality loss | Removes systematic starvation of high-id nodes; determinism preserved |
| P8 | Integer `progressTicks` | Recompute `effectiveLatency` per arrival check | Exact timing, less code, no float accumulation in the hot loop |
| P9 | Serialize active packets only | `freeList` order diverges post-seek — **requires P11** | Removes the bulk of remaining snapshot weight |
| P10 | Sim math restricted to exact IEEE ops | Coarser latency variety (more ties — handled by P2) | Makes "seed X reproduces this" true off your machine |
| P11 | Component hashes; defined coverage set | A hash that excludes state could hide a bug there | Turns determinism debugging from a bisect into a lookup; unblocks P5/P9 |
| P12 | Double-fill buffers on seek | ~1 ms per seek | Removes a visible streaking artifact on the flagship interaction |
| P13 | Budget scoped to 1×; high speed degrades fps | Admits 4× is not 60 fps in direct mode | Honest budget; becomes the real evidence for the Phase 6 worker gate |

---

## 6. ❌ Rejected Recommendations

Considered and declined. Recorded so they are not re-litigated.

| Proposal | Why rejected |
|---|---|
| **Add an AI/agent subsystem** | Never a requirement. A review checklist mentioning "AI" is not a feature request. P20 states the boundary in one sentence; that is the correct cost. |
| **Branching timeline tree** | §6.4's truncate-on-edit is a deliberate decision (§6.5), not an oversight. A branch tree is a product feature with UI, storage, and merge semantics — pure scope creep. |
| **Per-flow fairness / TCP-realistic congestion** | §5.3 already rejected this with reasoning that holds. P7 fixes the one *real* fairness defect (systematic id bias) in one line. Nothing else about the congestion model is wrong. |
| **Move the worker earlier than Phase 6** | D7's gate is correct. P13 sharpens *when* it trips. Building it before measurement contradicts §11 and makes Phases 1–5 harder to debug for no proven gain. |
| **Component/E2E test suite for render + UI** | §10's exclusion stands. Instanced-mesh component tests assert nothing real. P12 adds a manual acceptance checkbox, which is the right weight for a visual defect. |

---

## 7. Recommended Application Order

Must Fix items are not independent. Apply in this order:

1. **P11** (hash coverage) — P5 and P9 change what is hashed; specify the oracle before changing what it measures.
2. **P5** → **P9** — snapshot slimming, in that order.
3. **P6** — sizing is only solvable once P5 and P9 have landed.
4. **P1** → **P4** — event ordering, then the seek observer; both touch the tick/seek contract.
5. **P2**, **P3** — independent sim-core fixes; either order.
6. Should Fix P7, P8, P10 before Phase 1 sign-off; P12, P13 before Phase 4; P14, P15 anytime.

**Blocking:** P1, P2, P3, P5, P11 block Phase 1. P4, P6, P9 block Phase 2.
**Unchanged:** D1–D7, all module boundaries, the file tree, the phase structure. No new modules; no new dependencies.
