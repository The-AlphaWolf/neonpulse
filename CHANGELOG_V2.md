# CHANGELOG — IMPLEMENTATION_SPEC v1.0 → v2.0

**Applied:** all six Must Fix patches (P1–P6) from REVIEW_01_SPEC_PATCH.md.
**Not applied:** all Should Fix and Nice-to-Have items — tracked in new §14.
**Unchanged:** decisions D1–D7, module boundaries, file tree, phase structure, dependency list. No new modules. No new packages.

---

## P1 — Events apply only at the top of the tick

**Defect:** `SimController.inject()` mutated the world mid-tick while replay applied the same event cleanly before the next tick. Same log, two histories — the failure the whole architecture exists to prevent.

| Section | Change |
|---|---|
| §4.5 | New **Event timing contract**: `e.tick` is the tick at whose *start* the event takes effect. |
| §5.1 | `tick(world)` → `tick(world, events: SimEvent[])`. `applyEvent` documented as callable only from step 0. |
| §5.2 | New **step 0**: apply `events` in log order, before `world.tick++`. Steps 1–7 unrenumbered. |
| §5.3 | New rationale bullet on why batching beats mid-tick mutation. |
| §6.2 | `EventLog.append` now MUST throw when `e.tick <= world.tick`. |
| §6.3 | Seek loop calls `tick(world, log.eventsAt(world.tick + 1))` — identical entry point to live. |
| §6.4 | Branch injections stamped by the same rule. |
| §12.4 | `inject(e)` stamps `tick = world.tick + 1`, appends to log, **does not** call `applyEvent`. |
| §10 | New test **T2b** (live/replay event parity); added to the CI merge gate. |
| §13 | Invariant 4 extended: "applied **only** at step 0 — no mid-tick mutation". |

---

## P2 — Destination-rooted routing with specified tie-breaking

**Defect:** per-source shortest-path trees with unspecified tie-breaking permit forwarding loops on equal-cost paths — surfacing as an unexplained TTL-drop baseline that reads like a congestion bug.

| Section | Change |
|---|---|
| §5.1 | `recomputeRouting` respecified: one Dijkstra **per destination**, filling `routing[v * N + d] = parent(v)` in `d`'s tree. Ties MUST break toward lower `NodeId`; priority queue MUST break equal keys by lower `NodeId`. |
| §5.3 | New rationale bullet: loop-freedom becomes structural (all nodes read the same tree), at identical cost. |
| §3.1, §11 item 5 | Wording updated from "sources" to "destinations". |
| §10 | **T4** extended: grid topology with deliberate equal-cost ties; walk `nextHop` for all (src, dst) and assert termination within N hops. |
| §12.1 | Acceptance criterion added for the loop-freedom walk. |

---

## P3 — Two packet-pool leaks closed

**Defect A:** hop-count TTL never fires on packets that never move; a permanently stalled queue holds pool slots forever.
**Defect B:** `node:fail` stranded the node's entire queue.
Both end in pool exhaustion → `allocPacket` returns −1 → traffic silently stops. Conservation test T5 passes throughout, so the leak would ship green.

| Section | Change |
|---|---|
| §4.2 | New `packetMaxAge: Tick` (default 600) with tuning guidance (≥ 10 × `packetTtl` × mean hop latency). |
| §4.4 | `bornAt` documented as the age-TTL reference. |
| §4.9 | New rationale bullet: two TTLs, only the second bounds non-moving packets. |
| §5.1 | New `flushNodeQueue(world, node)`. |
| §5.2 | Step 5b: age check before next-hop lookup. New **applyEvent failure semantics** clause — `node:fail` flushes the queue; `link:down` drops in-flight packets on that link. |
| §5.3 | New rationale bullet explaining why T5 cannot catch this. |
| §7.3 | Cascade chain updated to begin with queue flush. |
| §10 | New test **T5b** (pool liveness): free slots stabilize above zero over 5,000 ticks with a stalled queue; failed node returns all slots. |
| §11 item 2 | Notes that both TTLs plus queue-flush are what keep the pool bounded. |
| §12.1 | T5b acceptance criterion; new risk entry for `packetMaxAge` mistuned low. |

---

## P4 — Incident detector wired into replay via observer callback

**Defect:** §7.4 claimed the detector re-runs during replay; §6.3's loop never called it. After a seek, the feed showed incidents with `startTick` ahead of the current tick. Phase 3's replay-parity criterion was untestable.

| Section | Change |
|---|---|
| §2.2 | Diagram annotated with the observer path. |
| §2.3 | Explicit rule: `timeMachine/` MUST NOT import `chaos/`. |
| §6.2 | New `ReplayObserver` type; `seek(target, observer?)`. |
| §6.3 | Loop calls `observer?.(world)` per tick; stays detector-free at the `sim` level. |
| §7.1, §7.2 | Detector documented as live observer *and* replay observer; `reset()` MUST precede a replay range. |
| §7.4 | Rationale rewritten: why the callback beats importing `chaos/` into `timeMachine/` or snapshotting incidents into `World`. |
| §12.0 | Lint acceptance check for the `timeMachine/ ⊥ chaos/` boundary. |
| §12.3, §10 T8 | Replay-parity acceptance criterion is now actually testable. |
| §12.4 | `SimController.seek` MUST `reset()`, pass `detector.onTick`, and replace its World reference wholesale. New risk entry for stale `World` references. |

*Incidentally applied:* **P15** — the unused `world` parameter was dropped from `Timeline.seek` as part of this signature change.

---

## P5 — `routing` excluded from snapshots

**Defect:** a 250k-entry derived table was serialized into every snapshot — ~1.5 MB of a ~2 MB payload and a 5–15 ms blocking `JSON.stringify` every 300 ticks (a frame hitch every 10 s), storing a value that can silently disagree with its own inputs.

| Section | Change |
|---|---|
| §4.6 | `routing` marked **DERIVED CACHE, NOT SNAPSHOTTED**; `routingDirty` also set by `deserialize`. |
| §4.7 | `Snapshot.state` documented as excluding derived state; new `bytes` field. |
| §4.9 | New rationale bullet: in `World` (hot-path cache) but out of snapshots (derived). |
| §5.1 | `hash()` MUST exclude `routing` — otherwise §6.3's restore assertion fails by construction. |
| §6.2 | Serialization contract: `serialize` omits `routing`; `deserialize` allocates and sets `routingDirty = true`. |
| §6.3 | Assertion annotated as holding across the exclusion. |
| §6.6 | Rationale bullet with the size/hitch numbers and the per-seek recompute cost. |
| §10 T3 | Asserts routing is absent from the serialized string and rebuilt identically on the first tick. |
| §11 | Notes the removed periodic serialization hitch. |
| §12.1 | Acceptance: mutate `routing` directly, assert hash unchanged. |
| §12.2 | Deleted the obsolete base64 `ponytail:` deferral (it optimized a payload that no longer exists); new over-exclusion risk entry. |
| §13 | New invariant 5: snapshots contain no derived state. |

*Partial P11:* the `routing` hash exclusion landed here. The rest of P11 (component hashes, pooled-slot and `freeList` coverage rules) stays open in §14.

---

## P6 — Snapshot retention rebuilt on a memory budget; seek criterion rescoped

**Defect:** §12.2 required ≤250 ms seek anywhere in a 20-minute session; the 40-snapshot ring covered 6.7 minutes. A seek to tick 30,000 meant replaying 30,000 ticks from zero — 60–120 s of frozen main thread, three orders of magnitude past the stated criterion.

| Section | Change |
|---|---|
| §1.5 | New term: **retained window**. |
| §4.2 | New `snapshotBudgetBytes` (default 64 MB / 67,108,864). |
| §4.7 | `Snapshot.bytes` for budget accounting. |
| §6.2 | `SnapshotStore(budgetBytes)`; new `windowStart()` and `bytesUsed()`. |
| §6.3 | K-bounded cost stated as conditional on `target >= windowStart()`. |
| **§6.5 (new)** | **Snapshot Retention & Sizing** — budget-driven oldest-first eviction, tick-0 permanently pinned, post-P5 size estimate (400–700 KB → ~100–150 snapshots ≈ 17–25 min), variable-window-by-design, and the deep-seek fallback contract. Records the v1 arithmetic error explicitly. |
| §6.6 | Renumbered from §6.5; new rationale bullet on budget vs fixed count. |
| §9.1 | `simStore.windowStart` added so the scrubber can render the boundary. |
| §9.2 | Ownership updated. |
| §12.2 | Criterion rewritten: ≤250 ms **within the retained window**; older seeks set `status: 'seeking'`, report progress, never block the render loop. New budget/eviction/`windowStart` criteria. New load-dependent-depth risk. |
| §12.5 | Scrubber must visually distinguish retained window from older history. |
| TOC | §6 expanded to six subsections. |

---

## Incidental changes

| Change | Origin |
|---|---|
| §13 invariant count 5 → 6; new invariant 5 (no derived state in snapshots) | P5 |
| §13 **Future extension boundary** paragraph — any future AI/agent layer must be read-only on `World` and act only via `SimEvent`s | P20 (Nice-to-Have, applied: one sentence, zero code, prevents the most likely future violation) |
| §3.2 adds "any AI/agent subsystem" to deliberate omissions | P20 |
| CI merge gate widened from T1+T2 to T1+T2b+T2 | P1 |
| Header table gains **Changes** row; `[P*n*]` markers throughout mark review-introduced clauses | bookkeeping |
| **§14 Deferred Review Items** (new) — all 14 unapplied recommendations with impact and target phase | bookkeeping |

---

## Verification status

| Property | v1.0 | v2.0 |
|---|---|---|
| Internal contradictions | 2 (§6.3 ⊥ §7.4, §2.3 ⊥ §9.1) | **1** — §2.3 ⊥ §9.1 remains (P14, Should Fix, deferred) |
| Unachievable acceptance criteria | 1 (§12.2 seek) | **0** |
| Known determinism defects | 2 (P1 event timing, P2 routing ties) | **0** |
| Known unbounded leaks | 2 (P3a, P3b) | **0** |
| Derived state in snapshots | 1 (`routing`) | **0** |

**Blocking status:** Phase 1 and Phase 2 are unblocked. P7, P8, P10, P11 remain recommended before Phase 1 sign-off; P12, P13 before Phase 4.
