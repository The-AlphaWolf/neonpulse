# NEONPULSE v1.0 — Release Notes

**Version:** 1.0.0
**Date:** 2026-08-27
**Status:** Certified for release — see `NEONPULSE_V1_CERTIFICATION.md`

---

## Overview

NEONPULSE is a real-time, deterministic network simulation you can watch, break, and
rewind. Five hundred nodes and roughly two thousand links carry up to ten thousand
concurrent packets across a neon 3D graph, simulated at 30 ticks per second and rendered
at 60 frames per second.

The distinguishing feature is that **the simulation is fully replayable**. Every run is a
pure function of one seed and one append-only event log. You can scrub backwards to any
retained moment, inspect the exact state that existed there, inject a failure into the
past, and watch a new branch of history play forward — bit-for-bit reproducibly.

Three properties make that possible, and they shape the whole architecture:

- **The simulation is pure.** `src/sim/` imports nothing outside itself — no rendering
  library, no framework, no clock. Determinism is testable because there is nothing else
  in the room.
- **Every external influence is an event.** Nothing reaches the simulation except a
  `SimEvent` applied at step 0 of a tick. The live path and the replay path run the
  identical code.
- **Per-frame data never touches the UI framework.** Simulation state reaches the GPU
  through pre-allocated typed-array buffers, never through React state or a store.

---

## Major systems

### Deterministic simulation core

A structure-of-arrays packet pool with a fixed capacity, allocated once and never resized.
Node queues are `Int32Array` ring buffers — `Array.shift()` is statically forbidden in the
codebase. Routing is one Dijkstra per destination over a **bucket queue (Dial's
algorithm)**, not a comparison heap, with buckets preallocated once and reused across
every sweep.

Determinism is defended structurally, not by convention: all iteration is ascending-id;
the only randomness is a single mulberry32 generator whose state lives in the world and is
snapshotted; a static test forbids transcendental arithmetic outside the one authorised
topology-layout exception; and every link latency is an integer.

The node sweep starts at `world.tick % N` rather than always at zero. Ascending-from-zero
is deterministic but systematically unfair — under saturation, low-id nodes would claim
shared capacity every tick and high-id nodes would never transmit, rendering as
permanently dark regions of the graph. Rotating the offset costs one modulo and removes
the bias without introducing any nondeterminism.

Measured steady-state cost at target scale: **0.55–0.62 ms per tick**.

### Time Machine

An append-only event log plus a memory-budgeted, banded snapshot store. Snapshots are
captured every K ticks, where **K is derived from measurement** — `floor(250 / tickCostMs)`
— not tuned by hand. On this reference machine K lands at **414–422**.

Retention uses three bands at K, 4K and 16K spacing, 32 snapshots each, with older
snapshots promoted outward as newer ones arrive. The tick-0 snapshot is pinned and never
evicted, so any moment in history remains reachable even after it falls out of the
retention window. Within a 64 MB budget this retains **over 150 minutes** of history.

Snapshots contain no derived state and no immutable config — routing tables, adjacency
and configuration are all rebuilt on restore. Everything is emitted as binary columns,
not JSON, with a versioned header that refuses to decode a mismatched or corrupted stream.

Measured: **441 KB per snapshot**, **3.2 ms to capture**, **24.9 ms for a band-A seek**
against a 250 ms budget.

### Chaos engine

Seven failure primitives — node failure and recovery, link down/up/degrade, traffic burst,
and region outage — plus three seeded scenarios: `random-chaos`, `cascade-primer` and
`rush-hour`. Each scenario uses **its own PRNG instance**, so loading a scenario cannot
perturb simulation randomness; a run with a scenario loaded but no events fired hashes
identically to one without.

Cascades are emergent, not scripted. A link whose utilization exceeds 0.95 in either
direction for 20 consecutive ticks degrades itself, halving capacity in **both**
directions. That is simulation physics, so it lives in `sim/`, never in `chaos/` — which
is why cascades replay deterministically and survive a snapshot restore mid-cascade.

An incident detector derives three blunt classes of incident (outage, sustained
utilization, drop-rate spike) with **ids derived from `(startTick, kind, subject)`, never
from a counter**. That is what lets you click an incident in the feed and have the seek
still resolve correctly after an intervening seek rebuilt the entire list.

### Rendering

Three draw calls for the whole scene. Nodes are one `InstancedMesh` over a detail-0
icosahedron (20 triangles each). Links are a single `LineSegments` buffer with two
independently coloured half-segments per link, so saturating one direction colours only
that half. Packets are instanced point sprites.

Packet motion is interpolated **in the vertex shader**. Two instanced attributes carry the
previous and current tick positions, and the shader computes `mix(aPrev, aCurr, uAlpha)`.
No `Matrix4` is composed per packet, and the per-frame path writes exactly one uniform —
`uAlpha`. Everything else updates at tick rate, not frame rate.

Buffers stay slot-indexed with no compaction; unoccupied slots render at zero size and
`InstancedMesh.count` tracks the pool high-water mark. Triangle count at target scale is
approximately **27,000**, against a ~50,000 budget.

### UI and state

Transport controls (play, pause, 0.5x–4x, single step), a three-zone timeline scrubber
that distinguishes fast band-A seeks from slower historical ones, chaos injection controls,
a scenario dropdown, an inspector showing **per-direction** link utilization, and a live
incident feed where clicking an incident seeks to it.

Two Zustand stores, updated at 4 Hz — never per frame. The controller is injected exactly
once at startup, and any action invoked before injection **throws** rather than silently
no-opping. Plain CSS; no component library.

### Performance hardening

Measurement-gated, and the gates were honoured in both directions.

**Staged routing recompute — gate tripped, feature built.** A topology event triggering a
full 500-destination sweep produced a 36–47 ms stutter, over the ~30 ms threshold. Routing
now computes 100 destinations per tick into a shadow table and swaps it in atomically when
complete, cutting worst-tick routing cost to roughly 3.5–3.8 ms. The live table is never
half-old and half-new, which preserves forwarding loop-freedom throughout the transition.

**Web Worker — gate not tripped, feature deliberately not built.** Main-thread tick p95
measured **0.5–1.6 ms** against a 4 ms trip threshold. Moving the simulation off-thread
would have added three rotating transferable buffer sets, a message protocol and a whole
class of neutered-buffer races to solve a problem that does not exist. Not building it is
a recorded outcome with its measurement, not an omission.

---

## Phase-by-phase summary

| Phase | Delivered |
|---|---|
| **0 — Scaffold** | Toolchain, and lint rules that encode the module dependency table as build errors. A forbidden import fails the build, not a review |
| **1 — Simulation core** | Types, PRNG, topology, bucket-queue routing, traffic, SoA packet pool with ring-buffer queues, congestion, drops, component hashing. Headless and provable by tests alone |
| **2 — Time Machine** | Binary serialization with a versioned header, append-only event log, banded budgeted snapshot store, seek/replay, branch-on-edit |
| **3 — Chaos engine** | Failure vocabulary, seeded scenarios with isolated PRNGs, the emergent cascade rule, incident detection with derived stable ids |
| **4 — Rendering** | The bridge, the controller, instanced nodes, half-segment links, shader-interpolated packet sprites, node picking, dev HUD |
| **5 — UI and state** | Two stores, transport, three-zone scrubber, chaos controls, inspector, incident feed |
| **6 — Performance hardening** | Dev HUD instrumentation, staged routing (gate tripped), Web Worker skipped (gate not tripped, recorded with its measurement) |

---

## Supported capabilities

- Deterministic simulation at 500 nodes / ~2,000 links / 10,000 concurrent packets, 30 tps
- Seek to any retained tick; band-A seeks complete in ~25 ms
- Over 150 minutes of retained history within a 64 MB snapshot budget
- Branch history: seek back, inject, resume — the future truncates and the branch is
  itself deterministic
- Seven chaos primitives and three seeded scenarios
- Emergent cascade failures that replay identically, including across a restore taken
  mid-cascade
- Live incident detection with ids stable across timeline rebuilds
- Per-direction link utilization throughout — simulation, bridge, rendering and inspector
- Node picking and inspection, including packet-level detail
- Dev HUD: tick p95, `fillBuffers` time and call count, draw calls, triangles, fps

---

## Known browser-only limitations

The following were **not** verified during certification because the certifying
environment could not composite browser frames. This was proven directly, not assumed:
WebGL 2.0 was available and the app booted correctly, but `requestAnimationFrame` fired
**zero times in 2,002 ms**. The render loop is rAF-driven, so no frames were produced.

Not verified:

- Frame rate at 1x, 2x and 4x speed, including the ≥55 fps worst-case target under
  `cascade-primer`
- Live `renderer.info` capture of draw calls and triangle count (both derived analytically
  instead, and the packet instance count was measured live: ~27,000 triangles, 3 scene objects)
- Visual smoothness of packet glide at 0.5x
- Visual absence of streaking while scrubbing (the mechanism — both buffers refilled and
  alpha reset to 0 on seek — is verified in source)
- Visual confirmation of two-tone link halves and of reroute-on-next-tick
- Click-to-select and click-empty-to-deselect behaviour
- React DevTools profiler confirmation of zero steady-state re-renders

What **was** verified in a real browser at full target scale: the app boots, the
accumulator holds `fillBuffers` to at most 2 calls per frame at 4x, tick p95 stays at
0.5–1.6 ms, and packet conservation holds exactly
(83,891 spawned = 75,739 delivered + 0 dropped + 7,749 in flight + 403 queued).

These items require a run on a machine with a compositing browser and a mid-range GPU.
None is a known defect; each is an unmeasured quantity.

---

## Upgrade path for future releases

The architecture freeze (§14) governs v1. Changes follow §14.3, with priority order:
determinism correctness → replay correctness → sim/render separation → performance.

Natural next steps, none of which require breaking the freeze:

- **Web Worker migration.** The design is already fixed in §12.6 and the `SimController`
  public surface is deliberately identical in both modes, so callers cannot tell which is
  live. Build it if a future scale target trips the tick p95 or 4x-fps gate. Three rotating
  transferable buffer sets, never two.
- **Larger topologies.** The routing table is `Int16Array`, so the hard ceiling is 32,767
  nodes and `createWorld` asserts it. Beyond a few thousand nodes, `STAGED_DESTS_PER_TICK`
  becomes the tuning knob.
- **Additional chaos primitives.** New event types extend the `SimEvent` union; anything
  reaching the simulation through the event log inherits replay for free.
- **Richer incident classification.** The detector's three blunt rules are deliberately
  conservative. Stable derived ids are the contract to preserve — never introduce a counter.
- **Snapshot compression.** The versioned header exists precisely so a future format can be
  introduced without silently mis-decoding an old stream.

Both machine-dependent measurements — tick cost and the K derived from it — should be
**re-measured per target machine**, not inherited from these notes. K is derived, never tuned.
