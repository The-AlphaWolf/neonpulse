# NEONPULSE Implementation Specification

| Field | Value |
|---|---|
| **Document** | IMPLEMENTATION_SPEC_V3.md |
| **Status** | Approved for implementation |
| **Version** | 3.1 |
| **Date** | 2026-08-27 |
| **Audience** | Implementing engineer (Claude Sonnet 5, Claude Code) |
| **Supersedes** | IMPLEMENTATION_SPEC_V2.md v2.0 |
| **Changes** | v2.0 applied the six Must Fix architecture patches from REVIEW_01_SPEC_PATCH.md (P1–P6). v3.0 applies the eleven Apply-Now performance recommendations from REVIEW_02_PERF_PATCH.md (R1–R11) plus promoted standing item P13. **v3.1 applies every remaining open item from both reviews** (P7, P8, P10–P12, P16–P19, R12–R15); §14 is now a closure record rather than a backlog. |

---

## Abstract

NEONPULSE is a deterministic, replayable 3D simulation of a packet-switched network — nodes route packets over links, congestion builds, failures cascade — rendered live in React Three Fiber, with a Time Machine to scrub history and a Chaos Engine to inject failures.

This document is the normative specification for its implementation. It defines the architecture, module boundaries, data model, algorithms, public APIs, testing requirements, performance requirements, and a phased implementation plan with acceptance criteria. It contains no production code; each phase is independently implementable from this document alone.

The key words **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** are to be interpreted as described in RFC 2119.

Text marked **[P*n*]** indicates a clause introduced or amended by design review #1 (architecture). Text marked **[R*n*]** indicates a clause introduced or amended by design review #2 (performance and scalability).

---

## Table of Contents

1. [Introduction](#1-introduction)
   - 1.1 [Scope](#11-scope)
   - 1.2 [Goals](#12-goals)
   - 1.3 [Non-Goals](#13-non-goals)
   - 1.4 [Scale Target](#14-scale-target)
   - 1.5 [Terminology](#15-terminology)
2. [System Architecture](#2-system-architecture)
   - 2.1 [Architectural Decisions](#21-architectural-decisions)
   - 2.2 [Component Diagram](#22-component-diagram)
   - 2.3 [Dependency Rules](#23-dependency-rules)
3. [Project Structure](#3-project-structure)
   - 3.1 [File Tree](#31-file-tree)
   - 3.2 [Deliberate Omissions](#32-deliberate-omissions)
4. [Data Model](#4-data-model)
   - 4.1 [Identity Types](#41-identity-types)
   - 4.2 [Configuration](#42-configuration)
   - 4.3 [Topology](#43-topology)
   - 4.4 [Packets](#44-packets)
   - 4.5 [Events](#45-events)
   - 4.6 [World State](#46-world-state)
   - 4.7 [Time Machine Types](#47-time-machine-types)
   - 4.8 [Incidents](#48-incidents)
   - 4.9 [Data Model Rationale](#49-data-model-rationale)
5. [Simulation Engine](#5-simulation-engine)
   - 5.1 [Public API](#51-public-api)
   - 5.2 [Tick Algorithm](#52-tick-algorithm)
   - 5.3 [Design Rationale](#53-design-rationale)
6. [Time Machine](#6-time-machine)
   - 6.1 [Model](#61-model)
   - 6.2 [Public API](#62-public-api)
   - 6.3 [Seek Algorithm](#63-seek-algorithm)
   - 6.4 [Branching Semantics](#64-branching-semantics)
   - 6.5 [Snapshot Retention & Sizing](#65-snapshot-retention--sizing)
   - 6.6 [Design Rationale](#66-design-rationale)
7. [Chaos Engine](#7-chaos-engine)
   - 7.1 [Architecture](#71-architecture)
   - 7.2 [Public API](#72-public-api)
   - 7.3 [Propagation Rules](#73-propagation-rules)
   - 7.4 [Design Rationale](#74-design-rationale)
8. [Rendering Architecture](#8-rendering-architecture)
   - 8.1 [The Bridge](#81-the-bridge)
   - 8.2 [Render Loop](#82-render-loop)
   - 8.3 [Interaction](#83-interaction)
   - 8.4 [Design Rationale](#84-design-rationale)
9. [State Management](#9-state-management)
   - 9.1 [Store Definitions](#91-store-definitions)
   - 9.2 [Ownership Rules](#92-ownership-rules)
   - 9.3 [Design Rationale](#93-design-rationale)
10. [Testing Requirements](#10-testing-requirements)
11. [Performance Requirements](#11-performance-requirements)
12. [Implementation Phases](#12-implementation-phases)
    - 12.0 [Phase 0 — Scaffold](#120-phase-0--scaffold)
    - 12.1 [Phase 1 — Simulation Core](#121-phase-1--simulation-core)
    - 12.2 [Phase 2 — Time Machine](#122-phase-2--time-machine)
    - 12.3 [Phase 3 — Chaos Engine](#123-phase-3--chaos-engine)
    - 12.4 [Phase 4 — Rendering](#124-phase-4--rendering)
    - 12.5 [Phase 5 — UI & State](#125-phase-5--ui--state)
    - 12.6 [Phase 6 — Performance Hardening](#126-phase-6--performance-hardening)
13. [Cross-Phase Invariants](#13-cross-phase-invariants)
14. [Review Closure Record](#14-review-closure-record)
    - 14.1 [Review #1 — architecture](#141-review_01_spec_patchmd--architecture)
    - 14.2 [Review #2 — performance](#142-review_02_perf_patchmd--performance)
    - 14.3 [Standing constraints carried forward](#143-standing-constraints-carried-forward)

---

## 1. Introduction

### 1.1 Scope

This specification defines the complete technical design of NEONPULSE: simulation core, time-travel subsystem, failure-injection subsystem, rendering layer, state management, testing, and performance strategy. It is the contract an implementing engineer builds against, one phase at a time.

### 1.2 Goals

- A deterministic network simulation whose entire history is reproducible from a seed and an event log.
- Real-time 3D visualization at 60 fps at the scale target (§1.4).
- Interactive time travel: scrub to any past tick, edit the past, resume.
- Failure injection with emergent (not scripted) cascade behavior.
- A simulation core testable headless in Node with zero mocks.

### 1.3 Non-Goals

- Topology editing (v1 topologies are generated, not edited).
- Per-flow fairness or TCP-realistic congestion modeling.
- Branching timeline trees (single timeline with truncate-on-edit).
- Persistence across sessions.
- Post-processing effects in v1 (bloom is a one-component later addition).

### 1.4 Scale Target

All performance decisions in this document are sized against exactly this target. Implementations MUST NOT design past it.

| Metric | Target |
|---|---|
| Nodes | 500 |
| Links | 2,000 |
| Concurrent packets | 10,000 |
| Simulation rate | 30 ticks/sec |
| Render rate | 60 fps |

### 1.5 Terminology

| Term | Meaning |
|---|---|
| **Tick** | One integer step of simulation time. The atomic unit of determinism. |
| **World** | The complete simulation state (§4.6). One mutable object. |
| **External event** | A `SimEvent` (§4.5) — the only channel by which anything outside the sim influences it. |
| **Event log** | Append-only record of all external events, indexed by tick. |
| **Snapshot** | Serialized `World` captured every K ticks; an optimization, never a source of truth. |
| **Bridge** | The SoA buffer layer that carries sim state to the renderer (§8.1). |
| **Incident** | A derived, UI-facing record of an observed failure episode (§4.8). |
| **Retained window** | **[P6]** The span of ticks covered by snapshots currently held in memory. |

---

## 2. System Architecture

### 2.1 Architectural Decisions

Each decision below is binding. The tradeoff column records what was consciously accepted. All seven survived design review #1 unchanged.

| # | Decision | Reasoning | Tradeoff accepted |
|---|---|---|---|
| D1 | Simulation is pure TypeScript; MUST NOT import React, Three, or any other layer | Testable in Node, portable to a Web Worker without rewrite; deterministic replay requires zero rendering entanglement | A bridge layer must copy sim state into render-facing buffers each frame |
| D2 | Deterministic fixed-tick simulation: integer ticks, seeded PRNG | Time Machine becomes trivial — replay = re-run; only external inputs need logging | Sim MUST NOT read `Date.now()`, `Math.random()`, or wall-clock time; speed control lives outside the tick function |
| D3 | Event sourcing for external inputs only | Seed + event log fully determines history; snapshots are an optimization | Seeking costs up to K ticks of re-simulation (K = snapshot interval) |
| D4 | Mutable world state; explicit serialization for snapshots | Immutability at 10k packets/tick is GC pressure for no benefit; determinism comes from the tick function | Snapshots must deep-serialize; a `hash()` function guards against accidental nondeterminism |
| D5 | Per-frame render data bypasses React entirely | React reconciliation at 60 fps over 10k packets is a non-starter | Two state worlds (Zustand at UI rate, typed arrays at frame rate); the boundary must stay disciplined |
| D6 | Chaos Engine is an event vocabulary, not a subsystem | Chaos injections are ordinary external events into the same log as user actions — one pipeline, replayable for free | Cascade logic lives inside sim rules; the chaos module only emits |
| D7 | Web Worker deferred to the final phase, behind a measured gate | The worker boundary complicates debugging and Time Machine development; the sim is already worker-shaped, so the move is cheap when needed | Main thread carries sim cost until measurement proves it must move |

### 2.2 Component Diagram

```
┌────────────────────────────────────────────────────────────────┐
│                          UI (React)                            │
│   Controls · Timeline scrubber · Inspector · Incident feed     │
│                    reads/writes Zustand stores                 │
└───────────────▲───────────────────────────────┬────────────────┘
                │ UI-rate state (≤4 Hz)         │ commands
┌───────────────┴───────────────┐   ┌───────────▼────────────────┐
│  state/  (Zustand)            │   │  engine/SimController      │
│  simStore · uiStore           │◄──┤  owns World, run loop,     │
└───────────────────────────────┘   │  speed, pause, seek        │
                                    └───┬────────▲───────┬───────┘
                 events (chaos, user)   │        │       │ snapshot/seek
┌───────────────────────────────┐       │        │  ┌────▼──────────────┐
│  chaos/                       ├───────┘        │  │  timeMachine/     │
│  vocabulary · scenarios       │                │  │  eventLog ·       │
│  incident detector (observes) │◄───────────────┤  │  snapshots ·      │
└───────────────────────────────┘   state reads  │  │  timeline         │
         ▲ detector passed as replay observer    │  └───────────────────┘
         └─────────────── [P4] ──────────────────┘
┌────────────────────────────────────────────────▼───────────────┐
│  sim/  (pure TS — no React, no Three, no Date, no Math.random) │
│  world · graph · routing · packets/congestion · traffic · rng  │
│  createWorld(cfg) · applyEvent(w,e) · tick(w,events) · hash(w) │
└────────────────────────────────┬───────────────────────────────┘
                                 │ engine/bridge copies to SoA buffers
┌────────────────────────────────▼───────────────────────────────┐
│  render/  (React Three Fiber)                                  │
│  InstancedMesh nodes · InstancedMesh packets · line links      │
│  useFrame: read buffers, interpolate, write instance matrices  │
└────────────────────────────────────────────────────────────────┘
```

### 2.3 Dependency Rules

Enforced with ESLint `no-restricted-imports`. Violations MUST be treated as build errors — they break the determinism guarantee.

| Module | May import from |
|---|---|
| `sim/` | `sim/` only |
| `timeMachine/` | `sim/` |
| `chaos/` | `sim/` |
| `engine/` | `sim/`, `timeMachine/`, `chaos/`, `state/` |
| `render/` | `engine/` (bridge buffers), `state/`, react, three |
| `state/` | `sim/` (types only); `engine/` **type-only** **[P14]** |
| `ui/` | `state/`, react |

**[P4]** `timeMachine/` MUST NOT import `chaos/`. The incident detector participates in replay only as an opaque observer callback supplied by `engine/` (§6.2, §6.3).

**[P14]** `state/` MUST NOT import `engine/` as a **value** at module scope. It MAY use TypeScript `import type` for the `SimController` type, which is erased at compile time and creates no runtime edge. The controller instance reaches the store exactly once, by injection: `App.tsx` constructs the controller and calls `simStore.init(controller)`; store actions then delegate through the stored reference. This is what makes §9.1's "actions delegate to `SimController`" true without a `state/ → engine/` runtime dependency — the arrow in §2.2 points `engine/ → state/`, and injection is how it stays that way. Lint MUST permit `import type` and reject a value import.

---

## 3. Project Structure

### 3.1 File Tree

```
neonpulse/
├── IMPLEMENTATION_SPEC_V2.md     # this document
├── index.html
├── package.json                  # vite, react, three, @react-three/fiber, @react-three/drei, zustand, vitest, typescript
├── tsconfig.json                 # strict: true
├── vite.config.ts                # includes vitest config
├── .eslintrc.cjs                 # dependency-boundary rule for sim/
└── src/
    ├── main.tsx                  # ReactDOM bootstrap only
    ├── App.tsx                   # layout shell: Canvas + UI panels
    │
    ├── sim/                      # PURE simulation core. Runs headless in Node tests.
    │   ├── types.ts              # all shared interfaces (§4) — single source of truth
    │   ├── rng.ts                # mulberry32 seeded PRNG; the ONLY randomness in sim
    │   ├── graph.ts              # topology generation, adjacency, node/link lookup
    │   ├── routing.ts            # per-destination Dijkstra (Dial's bucket queue) next-hop tables;
    │   │                         # rebuild on topology events
    │   ├── traffic.ts            # deterministic packet spawn schedule from seed + config
    │   ├── packets.ts            # packet pool, per-tick movement, link queues, congestion, drops
    │   ├── world.ts              # createWorld / applyEvent / tick — composes the above
    │   ├── serialize.ts          # World ⇄ Snapshot bytes; binary packet columns, JSON nodes/links;
    │   │                         # excludes all derived state
    │   └── hash.ts               # deterministic FNV-1a hash of world state (test oracle)
    │
    ├── timeMachine/
    │   ├── eventLog.ts           # append-only log of external SimEvents, indexed by tick
    │   ├── snapshots.ts          # memory-budgeted store of serialized snapshots every K ticks
    │   └── timeline.ts           # seek/replay controller; owns log + snapshots together
    │
    ├── chaos/
    │   ├── chaosEvents.ts        # typed constructors for failure events (the vocabulary)
    │   ├── scenarios.ts          # seeded scenario scripts → scheduled event lists
    │   └── incidents.ts          # detector: observes world transitions, emits Incident records
    │
    ├── engine/
    │   ├── simController.ts      # owns the World singleton, accumulator loop, speed/pause,
    │   │                         # wires eventLog + snapshots + incident detector into tick cycle
    │   └── bridge.ts             # RenderBuffers: SoA Float32Arrays filled from World after each tick
    │
    ├── render/                   # React Three Fiber. Reads bridge buffers, never World directly.
    │   ├── Scene.tsx             # Canvas, camera, lights, composition of the three meshes
    │   ├── Nodes.tsx             # InstancedMesh; color/scale by status & load
    │   ├── Links.tsx             # LineSegments, two half-segments per link, vertex colors
    │   │                         # by per-direction utilization [P17]
    │   ├── Packets.tsx           # InstancedMesh; position interpolated between ticks
    │   └── useSimFrame.ts        # shared useFrame hook: interpolation alpha, buffer reads
    │
    ├── state/
    │   ├── simStore.ts           # Zustand: run status, tick, speed, timeline extent (≤4 Hz updates)
    │   └── uiStore.ts            # Zustand: selection, hover, panel visibility, camera mode
    │
    └── ui/
        ├── ControlBar.tsx        # play/pause/speed/step
        ├── TimelineScrubber.tsx  # scrub bar bound to timeline.seek
        ├── Inspector.tsx         # details for selected node/link/packet
        └── IncidentFeed.tsx      # live incident list from detector
```

### 3.2 Deliberate Omissions

The following MUST NOT be added without an explicit requirement: `utils/`, `constants/`, or `hooks/` grab-bag directories; a config system beyond `SimConfig`; a plugin architecture; a topology editor; any AI/agent subsystem.

---

## 4. Data Model

All interfaces live in `src/sim/types.ts`. Everything is plain data — JSON-serializable, no methods, no classes — so snapshots are cheap to clone and worker-transferable later.

### 4.1 Identity Types

```ts
export type NodeId = number;          // dense indices 0..N-1: enables array-backed
export type LinkId = number;          // storage and SoA buffers. NOT strings/uuids.
export type PacketId = number;
export type Tick = number;            // integer simulation time
```

### 4.2 Configuration

Immutable after `createWorld`.

```ts
export interface SimConfig {
  seed: number;
  tickRate: number;                   // ticks per second, default 30
  nodeCount: number;
  topology: 'scale-free' | 'ring-hub' | 'grid';
  trafficRate: number;                // mean packet spawns per tick
  packetTtl: number;                  // max hops before drop
  packetMaxAge: Tick;                 // [P3] max ticks alive before drop, default 600.
                                      // Age-based backstop for packets that never move.
                                      // Tune ≥ 10 × packetTtl × mean hop latency so it
                                      // never fires under healthy traffic.
  snapshotInterval: number;           // [R4] K ticks between snapshots. NOT a fixed default:
                                      // K = floor(targetSeekMs / measuredTickMs), derived from the
                                      // Phase 1 measurement. Placeholder 60 until measured (§6.5).
  snapshotBudgetBytes: number;        // [P6] snapshot store memory ceiling, default 67_108_864 (64 MB)
  maxPackets: number;                 // pool size / hard cap, default 10_000
}
```

### 4.3 Topology

```ts
export type NodeStatus = 'up' | 'down' | 'degraded';
export type LinkStatus = 'up' | 'down' | 'degraded';

export interface SimNode {
  id: NodeId;
  x: number; y: number; z: number;    // fixed layout position, computed at world creation
  status: NodeStatus;
  kind: 'core' | 'edge' | 'leaf';     // affects capacity + render size
  queue: Int32Array;                  // [R8] fixed-size RING BUFFER of PacketId, length queueCapacity
  queueHead: number;                  // [R8] ring read cursor
  queueCount: number;                 // [R8] occupancy; queue-full when === queueCapacity
  queueCapacity: number;              // [R8] small power of two, default 128
  processedThisTick: number;
}

export interface SimLink {
  id: LinkId;
  a: NodeId; b: NodeId;               // bidirectional
  status: LinkStatus;
  baseLatency: number;                // [P10] INTEGER ticks to traverse when uncongested
  capacity: number;                   // packets admitted per tick, PER DIRECTION [P17]
  // [P17] Directional counters. Direction AB = travelling a→b, BA = b→a.
  // Shared-medium semantics are gone: each direction has its own admission budget.
  admittedAB: number; admittedBA: number;   // reset each tick
  utilAB: number; utilBA: number;           // rolling 0..1 EMA per direction
}
```

### 4.4 Packets

Pooled — see §11 item 2. **[R15]** Stored as a **structure of arrays**: typed-array columns indexed by `PacketId`. No per-packet object exists at runtime on any hot path.

```ts
// [R15] Enum ordinals, not string unions — columns are numeric.
export const enum PacketStatus { Pooled = 0, Queued = 1, InFlight = 2, Delivered = 3, Dropped = 4 }
export const enum DropReason  { None = 0, Ttl = 1, QueueFull = 2, NoRoute = 3, NodeDown = 4 }

// [R15] index === PacketId throughout. Allocated once at createWorld, never resized.
export interface PacketPool {
  capacity: number;                   // === config.maxPackets
  highWater: number;                  // [R10] highest occupied slot + 1; drives InstancedMesh.count
  src: Int32Array;  dst: Int32Array;
  status: Uint8Array;                 // PacketStatus ordinal
  currentLink: Int32Array;            // -1 when queued at a node
  progressTicks: Int32Array;          // [P8] INTEGER ticks elapsed on currentLink (was a 0..1 float)
  fromNode: Int32Array;               // travel direction on currentLink
  hops: Int32Array;
  ttl: Int32Array;
  bornAt: Int32Array;                 // [P3] also the age-based TTL reference
  diedAt: Int32Array;                 // -1 while alive
  dropReason: Uint8Array;             // DropReason ordinal
}

// [R15] Read-only view, materialized ON DEMAND for the Inspector and for test
// assertions only. The simulation MUST NOT allocate one on any per-tick path.
export interface PacketView {
  id: PacketId; src: NodeId; dst: NodeId; status: PacketStatus;
  currentLink: LinkId | -1; progressTicks: number; fromNode: NodeId;
  hops: number; ttl: number; bornAt: Tick; diedAt: Tick | -1; dropReason: DropReason;
}
function readPacket(pool: PacketPool, id: PacketId): PacketView;
```

### 4.5 Events

The ONLY inputs to the simulation; event-sourced.

```ts
export type SimEvent =
  | { tick: Tick; type: 'node:fail';     nodeId: NodeId }
  | { tick: Tick; type: 'node:recover';  nodeId: NodeId }
  | { tick: Tick; type: 'link:down';     linkId: LinkId }
  | { tick: Tick; type: 'link:up';       linkId: LinkId }
  | { tick: Tick; type: 'link:degrade';  linkId: LinkId; factor: number }  // capacity × factor
  | { tick: Tick; type: 'traffic:burst'; srcRegion: NodeId; multiplier: number; duration: Tick };
```

**[P1] Event timing contract.** `e.tick` identifies the tick at whose **start** the event takes effect. Events are applied exclusively in step 0 of §5.2 — never mid-tick, never on injection. This contract binds the live path and the replay path identically; violating it is the single fastest way to break invariant §13.4.

### 4.6 World State

```ts
export interface World {
  config: SimConfig;
  tick: Tick;
  rngState: number;                   // PRNG state is part of world state — required for replay
  nodes: SimNode[];                   // index === NodeId
  links: SimLink[];                   // index === LinkId
  adjacency: LinkId[][];              // [R11] DERIVED from links, NOT SNAPSHOTTED. Node → incident links.
  routing: Int16Array;                // [P5] DERIVED CACHE, NOT SNAPSHOTTED. [R12] Int16, not Int32:
                                      // NodeId < 32,767 is asserted at createWorld, so the table is
                                      // 500 KB not 1 MB — halving the cache footprint of nextHop,
                                      // the most frequent lookup in the tick.
                                      // Flattened next-hop table [src * N + dst] → NodeId | -1.
                                      // Rebuilt from topology + status whenever routingDirty.
  routingDirty: boolean;              // set by topology events and by deserialize; consumed by tick
  packets: PacketPool;                // [R15] SoA columns, index === PacketId
  freeList: Int32Array;               // [R15] pooled slot indices, used as a stack
  freeCount: number;                  // [R15] live length of freeList
  activeBursts: { untilTick: Tick; srcRegion: NodeId; multiplier: number }[];
  stats: WorldStats;
}

export interface WorldStats {
  spawned: number; delivered: number; dropped: number; inFlight: number;
  queued: number;                     // [P19] maintained counter; completes the T5 conservation identity
  avgLatencyTicks: number;            // exponential moving average
}
```

### 4.7 Time Machine Types

```ts
export interface Snapshot {
  tick: Tick;
  state: Uint8Array;                  // [R2] binary packet columns + JSON nodes/links via serialize.ts;
                                      // excludes all derived state (§4.6, §6.2)
  bytes: number;                      // [P6][R2] state.byteLength, for budget accounting
  hash: number;                       // hash(world) at capture time — replay verification
}
```

### 4.8 Incidents

Derived, NOT part of `World`; UI-facing.

```ts
export interface Incident {
  // [P18] DERIVED, not a counter: id = hash(startTick, kindOrdinal, primarySubjectId).
  // A counter restarts at 0 on detector.reset(), so ids would change under the UI on
  // every seek and §12.5's click-an-incident-to-seek would act on a stale id.
  id: number;
  kind: 'node-outage' | 'link-outage' | 'congestion-collapse' | 'cascade' | 'packet-storm';
  severity: 1 | 2 | 3;
  startTick: Tick;
  endTick: Tick | -1;                 // -1 = ongoing
  subjects: { nodes: NodeId[]; links: LinkId[] };
  summary: string;
}
```

### 4.9 Data Model Rationale

- **Dense numeric IDs, not UUIDs.** Arrays instead of Maps everywhere; `routing` becomes one flat `Int16Array` **[R12]**. Tradeoff: v1 cannot delete nodes (only fail them). Acceptable — topology mutation is a non-goal (§1.3).
- **`rngState` inside `World`.** A snapshot MUST capture PRNG state or replay diverges. This is the classic determinism bug; putting it in the state makes it impossible to forget.
- **`Incident` outside `World`.** Incidents are derived observations. Keeping them out of world state keeps snapshots smaller and replay simpler — the detector re-derives them during replay (§6.3, §7.4).
- **[P5] `routing` inside `World` but outside snapshots.** It is a live cache for hot-path lookups, so it belongs in `World`; it is a pure function of topology and status, so serializing it would store a derived value that can silently disagree with its own inputs. Excluding it removes that failure class and the bulk of snapshot weight. See §6.6.
- **[P3] `bornAt` serves two TTLs.** Hop-count TTL bounds path length; age TTL (`packetMaxAge`) bounds wall-lifetime. Only the second bounds packets that never move.
- **[P8] `progressTicks` as an integer counter, not a 0..1 float.** The v2 design advanced `linkProgress += 1 / effectiveLatency` and arrived at `>= 1`. Repeated addition of `1/3` reaches 0.99999…, not 1.0, so a 3-tick link silently takes 4 — and whether it does depends on the latency value, so measured latency quietly disagrees with configured latency. The integer form increments by 1 and compares `progressTicks >= effectiveLatency(link)`: exact, faster, and it removes float accumulation from the hottest loop in the simulation. It is strictly less code. Tradeoff: `effectiveLatency` is recomputed at each arrival check rather than once at admission — a few arithmetic ops per in-flight packet per tick, which also makes a mid-flight `link:degrade` affect packets already on the wire, more physically honest than the v2 behavior. The render-side fraction `progressTicks / effectiveLatency` is computed in `fillBuffers`, where floats are harmless.
- **[P10] Simulation arithmetic is restricted to exactly-specified operations.** Only `+`, `−`, `×`, `÷`, and `Math.sqrt` may appear in `sim/` — IEEE-754 specifies all five exactly. Transcendentals (`Math.sin/cos/pow/exp`) are permitted **only** in topology layout, and any simulation-relevant value derived from them — notably `baseLatency` — MUST be quantized to an integer before entering `World`. ECMAScript does not specify transcendental precision, so V8 and JavaScriptCore disagree in the last bits; since layout almost certainly uses `sin`/`cos` and `baseLatency` may derive from inter-node distance, an unquantized pipeline makes hashes differ across browsers. Nothing in v1 shares sessions across machines, so this is not urgent — but it is the difference between "seed X reproduces this cascade" being a fact and being a fact only on one laptop. Tradeoff: quantized latencies coarsen path-cost variety and so produce more equal-cost ties — already handled deterministically by §5.3's tie-break rule, and required anyway by [R5]'s bucket queue.
- **[R15] Structure of arrays for the packet pool.** 10,000 `Packet` objects are 10,000 pointer derefs per tick over a cache-hostile heap layout, in the hottest loop in the project. Typed-array columns are cache-linear, allocate nothing, and — with [R2] already having moved snapshots to a binary wire format — make serialization a column copy rather than an encoding step. This supersedes [P9] ("serialize only active packets"): the pool serializes as columns truncated at `highWater` plus an active mask, which is both smaller and simpler than filtering an object array. Tradeoff: field access is `pool.src[id]` rather than `p.src`, which reads worse; `readPacket` exists so the Inspector and tests keep an object-shaped view without the hot path paying for one.
- **[P17] Directional link capacity.** Each direction carries its own admission budget and utilization EMA. Recorded honestly: this was **rejected twice** by review, on the grounds that shared-medium semantics are legitimate and directional colouring was not a requirement. It is included at explicit direction. The cost is real — double the per-link counters, a doubled EMA, a doubled `linkUtil` bridge buffer, and links that must render as two independently coloured half-segments (§8.4, [R13]) — in exchange for congestion that reads correctly when traffic is asymmetric, which under a single failed core node it usually is.

---

## 5. Simulation Engine

### 5.1 Public API

`sim/world.ts`:

```ts
function createWorld(config: SimConfig): World;

// [P1] Applies one event's state change. Called ONLY from tick() step 0 and from
// createWorld's scenario preload. MUST NOT be called mid-tick by the controller.
function applyEvent(world: World, event: SimEvent): void;   // mutates; topology events set routingDirty

// [P1] Advances exactly one tick. `events` are those scheduled for the tick being
// entered (world.tick + 1); they are applied before any simulation work.
function tick(world: World, events: SimEvent[]): void;      // mutates
```

Per-module APIs:

```ts
// rng.ts — mulberry32. Small, fast, good enough for simulation (not crypto).
function rngNext(world: World): number;          // advances world.rngState, returns [0,1)

// graph.ts
function generateTopology(config: SimConfig, world: World): void;  // nodes, links, adjacency, positions

// routing.ts
// [P2] Runs Dijkstra ONCE PER DESTINATION over the undirected graph and fills the
// table by column: routing[v * N + d] = parent of v in d's shortest-path tree.
// Down links/nodes are excluded; weight = baseLatency × status penalty.
// Ties MUST break toward the lower neighbor NodeId; the queue MUST break
// equal-key ties by lower NodeId.
// [R5] MUST use a BUCKET QUEUE (Dial's algorithm), not a comparison heap. Weights are
// small integers, so bucket count is maxWeight × V and per-destination cost is
// O(E + maxWeight·V) with no comparisons and no per-visit allocation. Buckets MUST be
// preallocated once at world creation and reused across destinations and sweeps.
// maxWeight MUST be asserted small at createWorld; see §5.3 for the cost model.
function recomputeRouting(world: World): void;
function nextHop(world: World, at: NodeId, dst: NodeId): NodeId | -1;

// traffic.ts
function spawnTraffic(world: World): void;       // Poisson-ish via rngNext; respects activeBursts

// packets.ts
function stepPackets(world: World): void;        // queues → admission → movement → arrival
function allocPacket(world: World): PacketId | -1;   // [R15] pops freeList; updates highWater
function freePacket(world: World, id: PacketId): void;
// [P8][P17] Integer ticks to traverse `link` in the given direction, given its status and
// degrade factor. MUST return >= 1 (clamped) so progressTicks can never skip an arrival.
function effectiveLatency(world: World, link: LinkId, fromNode: NodeId): number;
// [P3] Drops every packet queued at `node` with dropReason='node-down' and frees the
// slots. Called by applyEvent on node:fail. Same treatment for in-flight packets on a
// link receiving link:down.
function flushNodeQueue(world: World, node: NodeId): void;

// hash.ts
// [P11] Coverage is normative, not incidental. hash() MUST cover: tick, rngState, every
// node's status / ring-queue CONTENTS (not raw backing-array bytes) / counters, every
// link's status / directional counters / utilization, all NON-POOLED packet columns,
// activeBursts, and stats.
// It MUST EXCLUDE: routing and adjacency (derived, not snapshotted — [P5][R11]; including
// them would make the §6.3 restore assertion fail by construction), config (immutable),
// pooled slot contents (stale garbage from previous lives), and freeList ORDER — which
// contributes only its length, since restore rebuilds it ascending and slot identity
// carries no meaning.
function hash(world: World): number;
// [P11] Same coverage, reported per component. T1/T2 assert on THIS, not on the scalar:
// a single 32-bit number says only THAT two runs diverged, and determinism failure is
// this project's designated top risk in its most common form — one field, one tick,
// somewhere in 10,000 packets. Component hashes turn a multi-hour bisect into a lookup.
function hashParts(world: World): { meta: number; nodes: number; links: number;
                                    packets: number; stats: number };
```

### 5.2 Tick Algorithm

The step order below is normative. **Order IS the determinism contract** — implementations MUST NOT reorder steps or iterate collections in anything other than ascending id order.

```
tick(world, events):
  0. [P1] for e of events (in log order): applyEvent(world, e)
        — the ONLY point at which external input enters the simulation
  1. world.tick++
  2. expire finished activeBursts
  3. if world.routingDirty → recomputeRouting(world); clear flag
  4. spawnTraffic(world)          — new packets enter src node queues
  5. stepPackets(world):
     a. reset per-tick counters ([P17] admittedAB, admittedBA, processedThisTick)
     b. [P7] for i in 0..N-1, visiting node (world.tick + i) % N:
        dequeue up to node capacity via the ring cursor
        ([R8] advance queueHead / decrement queueCount; Array.shift() is forbidden);
        for each packet:
          [P3] if world.tick - bornAt[p] > config.packetMaxAge → drop(Ttl)
          nextHop lookup → target link;
          if no route → drop(NoRoute)
          [P17] if link.admitted{AB|BA} >= capacity → stay queued (congestion)
          else admit: status=InFlight, progressTicks=0, admitted{AB|BA}++
     c. for each slot id in 0..highWater-1 (ascending): if status === InFlight,
        [P8] progressTicks[id]++;
        if progressTicks[id] >= effectiveLatency(world, link, fromNode) → arrive at far node:
           node down → drop('node-down')
           node is dst → delivered; freePacket
           queue full → drop('queue-full')
           ttl exceeded → drop('ttl')
           else enqueue
  6. [P17] update link.utilAB and link.utilBA (EMA of admitted{AB|BA}/capacity)
     + overload cascade rule (§7.3)
  7. update world.stats (including [P19] stats.queued)
```

**[P1]** Step 0 runs before `world.tick++`, so an event stamped tick T is applied at the top of the transition into tick T. The live path and the replay path invoke this identical code path with identical event arrays. **[R14]** When no events are scheduled — the overwhelmingly common case — `eventsAt` returns a **shared frozen empty array**, so the tick allocates nothing. `tick()` MUST NOT mutate the array it is handed.

**[P7] Node visit order rotates by tick.** The requirement is a *deterministic, tick-derived* order — not a *constant* one. Ascending-from-zero is deterministic but systematically unfair: under saturation, low-id nodes claim shared link capacity every tick before high-id nodes run at all, so node 3 always transmits and node 499 never does. That is a fairness artifact masquerading as a routing result, and it renders on screen as permanently dark regions of the graph. Starting the sweep at `world.tick % N` removes the bias, costs one modulo, and preserves determinism exactly because the offset is a pure function of `world.tick`.

**[P3] `applyEvent` failure semantics.** `node:fail` MUST flush the node's queue (`flushNodeQueue`), dropping each packet with `dropReason='node-down'` and freeing its pool slot. `link:down` MUST do the same for packets in flight on that link. Without this, failed infrastructure strands packets that never advance, never age out by hop count, and never return to the pool.

### 5.3 Design Rationale

- **Ascending-id iteration, always — rotated, never unordered [P7].** Any unordered iteration (object key order, Map insertion order after mutation) is a nondeterminism landmine. Arrays + ascending index kill the whole bug class; the tick-derived starting offset removes the fairness bias without reintroducing any nondeterminism.
- **[P1] Events enter only at step 0.** A live injection that mutates the world at an arbitrary point inside the current tick produces a different world than a replay that applies the same event cleanly before the next tick — same log, two histories. Batching events into `tick()` costs one parameter and ≤33 ms of injection latency, and buys provable live/replay equivalence. This is the mechanism behind invariant §13.4.
- **[P2] Destination-rooted shortest-path trees.** Forwarding is hop-by-hop: a packet at intermediate node `v` consults `v`'s row, not its source's. Per-source trees agree with one another only under globally consistent tie-breaking; with equal-cost paths (common on grid topologies, and made common on any topology by `link:degrade` quantizing weights) inconsistent ties let `src` choose path A while `v` routes back through `src` — a forwarding loop that manifests as an unexplained TTL-drop baseline resembling a congestion bug. One tree per destination makes loop-freedom structural: every node reads the same tree. Cost is identical (N Dijkstra runs either way); the lower-NodeId tie-break rule additionally pins behavior for reproducibility.
- **[P3] Two independent TTLs.** Hop-count TTL only decrements on movement, so it cannot bound a packet that never moves. Under sustained congestion, upstream queues stop draining permanently and their packets hold pool slots forever; once the pool fills, `allocPacket` returns −1 and traffic generation silently stops while the network appears to heal into stillness. Conservation test T5 passes throughout — the packets are correctly counted as `queued` — so the leak would pass CI and surface only after minutes of runtime. The age backstop closes it in one comparison.
- **Congestion = admission control + finite queues, not flow equations.** Queue-full drops and admission backpressure produce visually convincing congestion collapse (queues grow → latency grows → TTL drops spike) with ~40 lines of logic. Fluid-flow or TCP window modeling adds nothing visible at this abstraction level. `// ponytail: admission-control congestion; swap in per-flow fairness only if a feature needs it`.
- **[R5] Routing recompute only on topology events** (`routingDirty`), not per tick, and always via a bucket queue. Corrected cost model for a 500-destination sweep on a 2k-edge graph: **bucket queue (Dial's) ~5–10 ms** (~3.5M simple operations, no comparisons, no allocation); a carefully written typed-array binary heap ~40 ms; a naive object-based heap 100–150 ms. The v2 estimate of ~10–30 ms understated a heap by 2–5×, which mattered because §11 item 5's gate is *"stutter > ~30 ms observed"* — a heap implementation trips it on the first `node:fail`, and chaos scenarios fire those continuously, making that item's "build only if measured" discipline meaningless. Dial's is simultaneously faster **and less code** than a heap for small integer weights: an array of buckets and a scanning cursor, no sift-up/sift-down, no decrease-key. Its constraint is that `maxWeight` must stay small (bucket count is `maxWeight × V`), so `baseLatency` and the degrade penalty MUST remain small integers — asserted at world creation. Recompute stays event-driven regardless: even at 5–10 ms it is fatal per-tick. Tradeoff: routing ignores live congestion (packets do not route *around* congestion). Congestion-aware re-routing every T ticks MAY be added later as a periodic `routingDirty = true` — one line.
- **Speed control lives in the controller, not the sim.** `tick()` knows nothing about wall time. 2× speed = call `tick()` twice per accumulator window. Pause = stop calling. Sim purity preserved.

---

## 6. Time Machine

### 6.1 Model

Deterministic sim + seed + external event log ⇒ any past state is recomputable. Snapshots exist only to bound recompute cost.

```
history(t) = replay from snapshot floor(t) applying logged events, ticking to t
```

### 6.2 Public API

```ts
// timeMachine/eventLog.ts
class EventLog {
  // [P1] e.tick MUST be > world.tick. Appending at or before the current tick is a
  // programming error and MUST throw — that tick is already computed and cannot be
  // re-derived, so accepting it would desynchronize live state from the log.
  append(e: SimEvent): void;
  eventsAt(tick: Tick): readonly SimEvent[];       // [R14] returns a SHARED FROZEN empty array
                                                   // when nothing is scheduled — no per-tick garbage
  eventsInRange(from: Tick, to: Tick): SimEvent[];
  truncateAfter(tick: Tick): void;                 // branch: seek back + new input discards future
}

// timeMachine/snapshots.ts
class SnapshotStore {
  constructor(budgetBytes: number);                // [P6]
  capture(world: World): void;                     // serialize + hash; every K ticks
  nearestAtOrBefore(tick: Tick): Snapshot | null;
  truncateAfter(tick: Tick): void;
  windowStart(): Tick;                             // [P6] oldest retained snapshot tick (0 if tick-0 pinned)
  fastWindowStart(): Tick;                         // [P16] floor of band A — the ≤250 ms seek region
  bytesUsed(): number;                             // [P6]
}

// timeMachine/timeline.ts
// [P4] `observer` is an opaque per-tick callback supplied by engine/ so the incident
// detector can rebuild over the replayed range. timeMachine/ MUST NOT import chaos/.
type ReplayObserver = (world: World) => void;

class Timeline {
  constructor(log: EventLog, snapshots: SnapshotStore);
  seek(target: Tick, observer?: ReplayObserver): World;   // returns a NEW world; caller replaces its reference
  maxTick(): Tick;                                        // extent for the scrubber
  onTick(world: World): void;                             // called by controller after each live tick;
                                                          // captures snapshot when tick % K === 0
}
```

Plus in `sim/serialize.ts`: `serialize(world): Uint8Array` / `deserialize(bytes, config): World` **[R2][R11]**.

**[P5][R11] Derived-state exclusion.** `serialize` MUST NOT emit `routing`, `adjacency`, or `config`. `deserialize` MUST allocate `routing` at the correct size and set `routingDirty = true`; MUST rebuild `adjacency` from `links` in one pass; and MUST take `config` from the owning `SnapshotStore`, which holds the single immutable copy. Invariant §13.5 admits no exceptions — `adjacency` is as derived as `routing`.

**[R2][R15] Encoding contract.** `serialize` MUST emit the packet pool's typed-array columns directly, truncated at `highWater` **[R10]**, alongside an active mask — no per-packet encoding step exists, because [R15] already stores the pool in wire layout. This supersedes [P9]: truncation plus mask is smaller and simpler than filtering an object array. `deserialize` MUST rebuild `freeList` in **ascending index order** — restoring a permuted free list would change future allocation order and break replay; [P11]'s rule that `freeList` contributes only its length to the hash is what makes the rebuild safe. Nodes and links MAY remain JSON in v1 (see §6.5 for what encoding them buys). The byte stream MUST begin with a header carrying a format version and the packet field count; `deserialize` MUST reject a mismatch rather than decode misaligned columns.

### 6.3 Seek Algorithm

```
seek(target, observer?):
  snap = snapshots.nearestAtOrBefore(target)     // guaranteed: tick-0 snapshot always pinned
  world = deserialize(snap.state)                // [P5] routing empty; routingDirty = true
  assert hash(world) === snap.hash               // [P5] hash excludes routing, so this holds
                                                 // across the exclusion; corruption guard intact
  while world.tick < target:
    tick(world, log.eventsAt(world.tick + 1))    // [P1] identical entry point to the live path
    observer?.(world)                            // [P4] detector rebuild, if supplied
  return world
```

**[P4]** The loop is a `sim`-level primitive and stays detector-free; the observer parameter is how `engine/` re-derives incidents without inverting the dependency direction (§2.3).

**[P6]** Cost is bounded by K ticks **only when `target >= snapshots.windowStart()`**. Targets older than the retained window fall back to the pinned tick-0 snapshot and replay from zero — see §6.5.

**[R4]** Within the window, `seekMs ≈ K × tickMs + decodeMs`. **[R2]** `decodeMs` is a binary column copy (sub-millisecond), not a 20–40 ms `JSON.parse` plus 10,000 object allocations.

### 6.4 Branching Semantics

Seeking backward then injecting a new event **truncates the future**: `log.truncateAfter(t)`, `snapshots.truncateAfter(t)`, resume live from `t`. Single linear timeline; no branch tree.

**[P1]** The injected event is stamped `tick = world.tick + 1` like any other, so a branch is created by the same mechanism as ordinary input.

### 6.5 Snapshot Retention & Sizing

**[P6]** Retention is governed by a **memory budget**, not a snapshot count.

- `SnapshotStore` holds serialized snapshots up to `config.snapshotBudgetBytes` (default 64 MB), evicting oldest-first. The **tick-0 snapshot is permanently pinned** and never evicted.
- **[R3] Snapshot size, corrected.** The v2 estimate of 400–700 KB silently assumed packets cost about what nodes cost. They do not: the pool is 20× the node count and each packet carries twelve fields including a float JSON renders at full precision (~200 bytes each). Actual arithmetic at the scale target:

  | Encoding | Nodes | Links | Packets | Per snapshot | @64 MB | Retained window |
  |---|---|---|---|---|---|---|
  | JSON throughout (v2 as written) | ~200 KB | ~240 KB | **~2.0 MB** | **~2.4 MB** | ~26 | ~7,800 ticks ≈ **4.3 min** |
  | **[R2]** binary packets (v3 required) | ~200 KB | ~240 KB | ~480 KB | **~920 KB** | ~70 | ~21,000 ticks ≈ **11.6 min** |
  | [R2] extended to nodes and links | ~20 KB | ~56 KB | ~480 KB | ~600 KB | ~106 | ~31,800 ticks ≈ **17.7 min** |

  The bottom row is the figure v2 claimed without the encoding that produces it. **R2 is therefore load-bearing, not an optimization:** without it the retained window is under five minutes at the default budget.
- **[R4] Choosing K.** Seek latency inside the window is `seekMs ≈ K × tickMs + decodeMs`. At the §11 budget of 4 ms/tick, **K=300 yields ~1,200 ms** — nearly 5× the §12.2 criterion. K MUST therefore be **derived, not defaulted**: `K = floor(targetSeekMs / measuredTickMs)`, giving K ≈ 60 at 4 ms/tick and a 250 ms target. Phase 2 MUST record the measured tick cost and the resulting K rather than shipping a placeholder.
- **[R4] K is a three-way tension** — seek latency × history depth × memory. Halving K doubles the snapshot count covering the same span, so tightening seek latency spends retained window. At K≈60 with R2's ~920 KB snapshots, a 64 MB budget covers ~70 snapshots ≈ 4,200 ticks ≈ **2.3 minutes** — which is why [P16]'s retention ladder is applied below rather than left as an option.
- **[P16] Exponential retention ladder.** Uniform eviction under a flat budget forces the whole retained window to shrink when K shrinks — exactly the squeeze [R4] creates. Retention is therefore **banded**: recent snapshots are kept at every K, older ones at every 4K, oldest at every 16K. Concretely, at K=60 with ~600 KB snapshots ([R15] having extended binary encoding to every column):

  | Band | Spacing | Count | Span | Worst seek in band |
  |---|---|---|---|---|
  | A (recent) | K = 60 | 32 | 1,920 ticks ≈ 64 s | ~240 ms |
  | B | 4K = 240 | 32 | 7,680 ticks ≈ 4.3 min | ~960 ms |
  | C (oldest) | 16K = 960 | 32 | 30,720 ticks ≈ 17 min | ~3.8 s |

  96 snapshots ≈ **58 MB**, inside the 64 MB budget, covering ~40,320 ticks ≈ **22 minutes** — restoring and exceeding the depth [R3] showed v2 never actually had. Demotion happens on capture: when band A overflows, its oldest snapshot is either promoted into band B (if it lands on a 4K boundary) or dropped. Tradeoff: seek latency is no longer uniform — it degrades by band, so `windowStart()` alone no longer describes the fast region. `SnapshotStore` MUST therefore also expose `fastWindowStart()` (band A's floor), and §12.5's scrubber renders **three** zones, not two. Band sizes are named constants — the ladder is a tuning surface, not a fixed shape.
- Snapshot size scales with live packet count, so the retained window is **variable by design**: heavy load buys less history for the same memory. `windowStart()` reports the current floor and drives the scrubber's fast-seek region.
- Seeks with `target < windowStart()` replay from tick 0. At ~2–4 ms per tick this is seconds-to-minutes for a deep target; such seeks MUST set `simStore.status = 'seeking'`, report progress, and MUST NOT block the render loop.

For reference, the v1 design's fixed 40-snapshot ring covered 12,000 ticks ≈ 6.7 minutes — which is why the v1 acceptance criterion of "≤250 ms seek anywhere in a 20-minute session" was unachievable and has been rescoped in §12.2.

### 6.6 Design Rationale

- **Re-simulation over state diffs / reverse ticks.** Reverse simulation is a research project; diff logs double memory and create a second source of truth that drifts. Re-sim is ~50 lines and provably correct because determinism is independently tested (§10). Tradeoff: seek latency bounded by K within the retained window — tune `snapshotInterval` if scrubbing feels sticky.
- **[P5][R11] Derived state stays out of snapshots.** `routing` and `adjacency` are pure functions of topology plus node/link status, both already captured; `config` is immutable for the world's lifetime. Storing any of them duplicates a value that can never legitimately disagree with its inputs — until it does, at which point a snapshot replays into a different world than the live run produced. `routing` was also a dominant cost: ~250k integers ≈ 1.5 MB and 5–15 ms of blocking `JSON.stringify` per capture. Recomputation costs one bucket-queue sweep (5–10 ms, §5.3) per *seek*, where it is noise against the up-to-K ticks of re-simulation already occurring.
- **[R2] Binary packet columns.** Removing `routing` did **not** remove the periodic serialization hitch — it only promoted packets to the dominant term. 10,000 packets are ~2 MB of JSON; `JSON.stringify` over object-heavy data of that size runs ~10–20 ms, and `JSON.parse` plus allocating 10,000 objects on seek runs ~20–40 ms. That is a 10–20 ms hitch every K ticks and a 20–40 ms tax on every seek. Binary columns are ~48 bytes/packet (**4× smaller**) written at memcpy speed (**~50× faster**), and a `Uint8Array` is directly transferable to the Phase 6 worker where a JSON string is not. Tradeoff: snapshots stop being human-inspectable, and the codec must track the `Packet` field list — mitigated by the version/field-count header (§6.2) and caught immediately by T3's round-trip hash equality.
- **[P6] Budgeted retention over fixed count.** Snapshot size varies with load, so a fixed count yields unpredictable memory while a fixed budget yields predictable memory and a variable — but honestly reported — history depth. Stating `windowStart()` in the API makes the fast/slow seek boundary a first-class fact the UI can render rather than a surprise.
- **Unbounded event log.** Events are tiny (~40 bytes) and are kept for the whole session; only snapshots are evicted.
- **No branching tree of timelines.** Single timeline with truncate-on-edit. A branch tree is a whole product feature nobody asked for.

---

## 7. Chaos Engine

### 7.1 Architecture

Chaos is **three thin pieces over the existing event pipeline** — not a subsystem:

1. **Vocabulary** (`chaosEvents.ts`) — typed constructors returning `SimEvent[]`, appended to the same `EventLog` as user actions. **Chaos is therefore replayable for free.**
2. **Scenarios** (`scenarios.ts`) — seeded scripts that pre-generate event schedules. A scenario MUST use its own PRNG instance, not the world's — scenario generation must not perturb sim randomness.
3. **Incident detector** (`incidents.ts`) — read-only observer, called by the controller after each tick **and passed to `Timeline.seek` as the replay observer** (§6.2). Watches transitions (node up→down, sustained per-direction utilization > 0.9 **[P17]**, drop-rate spikes) and opens/closes `Incident` records. Groups correlated failures within a time window into a single `cascade` incident.

### 7.2 Public API

```ts
// chaosEvents.ts — pure constructors, all return SimEvent[]
nodeFail(tick, id); nodeRecover(tick, id); linkDown(tick, id); linkUp(tick, id);
linkDegrade(tick, id, factor); trafficBurst(tick, src, mult, dur);
regionOutage(world, tick, center, radius): SimEvent[];   // BFS from center, fail nodes+recover later

// scenarios.ts
type Scenario = { name: string; generate(config: SimConfig, seed: number): SimEvent[] };
const scenarios: Scenario[];   // 'random-chaos' | 'cascade-primer' | 'rush-hour'

// incidents.ts
class IncidentDetector {
  onTick(world: World): void;         // called after each tick (live AND as replay observer)
  reset(): void;                      // MUST be called before a seek's replay range
  readonly incidents: Incident[];
}
```

### 7.3 Propagation Rules

Cascading behavior is simulation physics and lives in `sim/`, not `chaos/`:

- Node fails → its queue is flushed **[P3]** → its links stop admitting (tick step 5b) → `routingDirty` → reroute → surviving paths absorb load → utilization climbs → queues fill → drops spike.
- **Overload cascade rule** (tick step 6): a link with **[P17]** *either* `utilAB` or `utilBA` above 0.95 sustained for `M` ticks flips itself to `degraded` (capacity halved **in both directions** — degradation is a property of the link, not of one direction), which can snowball. Cascades are thereby *emergent* rather than scripted — and deterministic, so replays reproduce them exactly.

### 7.4 Design Rationale

- **Emergent cascades over scripted ones.** The chaos module injects only *primary* failures; the sim produces secondary effects. More honest, less code, Time-Machine-consistent. Tradeoff: cascade tuning is indirect — thresholds (`M`, 0.95, degrade factor) MUST live as named constants in `packets.ts` for tuning.
- **[P4] Detector re-derivation is wired at the controller, not inside the seek loop.** `SimController.seek(t)` MUST call `detector.reset()` and then pass `detector.onTick` as the `ReplayObserver` to `Timeline.seek`, so the incident list is rebuilt across the replayed range and always matches the visible timeline position. Wiring it inside `timeMachine/` would force a `timeMachine → chaos` import, violating §2.3; snapshotting incidents into `World` would contradict §4.9's separation of derived state and inflate every snapshot. The callback is the only option that preserves both.

---

## 8. Rendering Architecture

### 8.1 The Bridge

`engine/bridge.ts` is the sim/render boundary. The renderer MUST NOT touch `World` directly.

```ts
interface RenderBuffers {
  // [R1] Double-buffered: [previous tick, current tick]. Uploaded as the two instanced
  // attributes aPrev/aCurr; the lerp between them happens in the VERTEX SHADER, not here.
  // Indices are POOL SLOT indices and MUST stay slot-indexed — see the compaction
  // rejection in §8.4.
  packetPos: [Float32Array, Float32Array];   // xyz × maxPackets
  packetSize: Float32Array;                  // [R10] per-slot size; 0 degenerates an inactive slot
  packetCount: number;                       // [R10] high-water mark = InstancedMesh.count
                                             // [R15] copied straight from PacketPool.highWater
  nodeStatus: Uint8Array;                    // enum per node
  nodeLoad: Float32Array;                    // queue fill 0..1
  linkUtil: Float32Array;                    // [P17] 0..1 × 2 per link — AB then BA
  tick: Tick;
}
function fillBuffers(world: World, buffers: RenderBuffers): void;  // swap, then write
```

`fillBuffers` computes each packet's world-space xyz from `(link endpoints, fromNode, progressTicks / effectiveLatency)` **[P8]**, writes `packetSize[i] = 0` for unoccupied slots, and copies `packetCount` from `PacketPool.highWater` **[R15]**. This exact buffer set becomes the transferable worker message in Phase 6 — the boundary is designed once and reused.

**[P12] After a seek, both buffers MUST be filled.** `fillBuffers` MUST be invoked so that `prev` and `curr` both hold the restored tick's positions (write, swap, write), and the controller MUST reset interpolation alpha to 0. Otherwise `prev` still holds positions from the pre-seek tick — potentially minutes away in simulation time — and the first frame lerps all 10,000 packets across the entire graph. That happens on **every scrub**, i.e. the flagship feature's most-used interaction, and reads as a rendering bug rather than the two-line initialization bug it is.

**[R9] Call frequency.** `fillBuffers` MUST run **at most twice per rendered frame** — only for the final two ticks of the accumulator batch. Intermediate ticks within a batch MUST NOT fill buffers: at 4× speed the batch is 2–4 ticks and only the last two can possibly be displayed, so filling after every one discards 50–75% of the work in the frame that is already most contended. At 1× the batch is 0–1 ticks and behavior is unchanged.

### 8.2 Render Loop

- `SimController` runs a `requestAnimationFrame` accumulator: `while (acc >= tickMs) { tick(...); acc -= tickMs }`, then `alpha = acc / tickMs`.
- **[R1] Packets:** `useSimFrame` writes **one uniform** — `uAlpha` — and nothing else. The vertex shader computes `position = mix(aPrev, aCurr, uAlpha)`. The `aPrev`/`aCurr` attributes are uploaded only when a tick produced new data (≤30 Hz), never per frame.
- Nodes: per-instance color (status) and scale (load). **[R13]** Links: vertex colors from `linkUtil`, refreshed **at tick rate, not frame rate** — `utilAB`/`utilBA` are EMAs that move slowly, so a per-frame rewrite of 8,000 vertex colors buys nothing visible. Set `needsUpdate` flags; nothing else re-renders.
- **React renders structure once.** The three components (`Nodes`, `Links`, `Packets`) mount one instanced object each and MUST NOT re-render on sim data. Only UI panels re-render, driven by throttled Zustand updates.

### 8.3 Interaction

- Node picking: raycast against the nodes `InstancedMesh` (`instanceId` → `NodeId`) → `uiStore.select(...)`.
- Packet picking: omitted in v1 — 10k moving instances raycast poorly; the Inspector lists packets at a selected node instead.
- Selection highlight: per-instance color write, not extra meshes.

### 8.4 Design Rationale

- **Instancing for everything.** 3 draw calls for the whole scene (nodes, links, packets) vs thousands. Non-negotiable at the scale target.
- **[R1] Packets are point sprites with GPU-side interpolation — never a mesh per packet.** Packets MUST be drawn as camera-facing sprites (a single instanced unit quad, 2 triangles, or `THREE.Points`). Per-packet GPU data is **position only**: two `InstancedBufferAttribute`s of 3 floats (`aPrev`, `aCurr`), never a `Matrix4`. Three costs collapse at once. *Geometry:* three.js `SphereGeometry` defaults to 32×16 ≈ 1,024 triangles, so 10,000 packets as spheres would be **10.2 million triangles per frame** for objects a few pixels wide; sprites cost 20,000 — a ~500× reduction, and nothing of the neon look is lost because packets *are* glowing dots. *Bandwidth:* `instanceMatrix` is 16 floats/instance = 640 KB re-uploaded every frame ≈ **38 MB/s**; two position attributes are 24 bytes/instance = 240 KB at tick rate ≈ 7 MB/s. *CPU:* composing 10,000 `Matrix4`s per frame is 160,000 float writes plus call overhead — 1–3 ms against a 2 ms budget, every frame — versus one uniform write. Tradeoff: a custom `ShaderMaterial` (or `onBeforeCompile`) replaces a stock material, and per-packet rotation/scale becomes inexpressible. Neither is wanted — §8.3 already omits packet picking.
- **[P17][R13] Links render as two half-segments, and `linewidth` is not available.** With directional utilization each link needs two independently coloured halves — `a→midpoint` and `midpoint→b` — so the `LineSegments` geometry carries 4,000 segments / 8,000 vertices rather than 2,000 / 4,000. Still one draw call, still trivial. **Recorded so it is not discovered during visual tuning:** `LineBasicMaterial` ignores `linewidth` on nearly every platform — lines are always 1 px. If the neon look later demands thick links, `LineSegments` must be replaced by instanced quads, which changes the Links draw call and its share of the frame budget. That is a known re-architecture, not a surprise.
- **[R7] Node geometry MUST be low-poly** — `IcosahedronGeometry(r, 1)` (80 triangles) or lower. Stock `SphereGeometry` defaults (≈ 1,024 triangles) are forbidden: 500 nodes would cost ~512k triangles for objects a few pixels wide, ~25× the necessary vertex load, and it is exactly the default nobody revisits once the scene "looks fine". Tradeoff: visible faceting at close camera range — which, with emissive neon materials, reads as intentional.
- **[R10] `InstancedMesh.count` is the pool high-water mark**, not `maxPackets`, so an early or lightly-loaded session pays no vertex cost for empty slots. Inactive slots below the mark are degenerated in-shader via `packetSize = 0`. Tradeoff: one long-lived high-id packet pins the mark high — degrading to today's behavior, never worse.
- **[R10] Compaction is explicitly rejected.** Packing active packets densely into the front of the buffer is the obvious optimization and it is wrong: dense indices are **not stable across ticks**, so one low-id packet spawning or dying shifts every subsequent index, `aPrev[i]` and `aCurr[i]` come to refer to different packets, and every packet lerps toward a stranger's position. Slot-indexed (sparse) buffers are what make the GPU interpolation above correct. Recorded here because the reason is non-obvious and the symptom — a screen full of streaking packets — costs a day to trace.
- **Interpolation between ticks** decouples 30 tps sim from 60 fps render — packets glide instead of stepping. Cost: one extra buffer copy per tick (the double-buffer swap is a pointer swap; only the write is real work).
- **No post-processing in v1.** Bloom sells "neon" but drei's `Bloom` can be added as one component later; it changes zero architecture. Emissive materials + dark background get 80% of the look free.

---

## 9. State Management

### 9.1 Store Definitions

Two Zustand stores. The `World` object is **not** in any store — it is owned by `SimController` (module singleton); stores hold only UI-rate projections.

```ts
// state/simStore.ts — updated by SimController, throttled to ≤4 Hz
interface SimStore {
  status: 'running' | 'paused' | 'seeking';
  speed: 0.5 | 1 | 2 | 4;
  tick: Tick;                 // display tick (throttled)
  maxTick: Tick;              // timeline extent
  windowStart: Tick;          // [P6] oldest fast-seekable tick; scrubber renders the boundary
  stats: WorldStats;          // throttled copy
  incidents: Incident[];
  // actions (delegate to SimController):
  play(): void; pause(): void; setSpeed(s): void; stepOnce(): void;
  seek(t: Tick): void;
  inject(e: SimEvent): void;  // chaos buttons / user actions
  loadScenario(name: string): void;
  // [P14] One-time injection from App.tsx. Every other action delegates through the
  // stored controller and MUST throw a named error if called before init.
  init(controller: SimController): void;   // `import type { SimController }` only
}

// state/uiStore.ts — updated by render/UI interactions
interface UiStore {
  selectedNode: NodeId | null;
  selectedLink: LinkId | null;
  hoveredNode: NodeId | null;
  cameraMode: 'orbit' | 'follow';
  panels: { inspector: boolean; timeline: boolean; incidents: boolean };
}
```

### 9.2 Ownership Rules

0. **[P14]** `App.tsx` constructs the `SimController` and calls `simStore.init(controller)` before rendering any panel. `state/` holds the reference; it never imports `engine/` as a value (§2.3). Actions called before `init` MUST throw — never no-op silently, which would present as a dead UI with no error.
1. `SimController` writes `simStore` (status/tick/stats/incidents/windowStart). UI only calls its actions.
2. The render layer writes `uiStore` (picking) and reads it (highlight). It MUST NOT write `simStore`.
3. Per-frame data (positions, colors) MUST NOT pass through Zustand — bridge buffers only.

### 9.3 Design Rationale

Two stores instead of one keeps the write-frequency contract visible: `simStore` is controller-driven and throttled; `uiStore` is interaction-driven and instant. More than two is ceremony. **[P14] Injection over import.** A store that imports the controller module directly would invert §2.2's arrow and create an `engine/ ⇄ state/` cycle — the controller writes the store, so the store must not construct or import the controller. Passing the instance in once at startup costs one action and keeps the dependency table honest; a rule the spec's own design violates is a rule that gets ignored wholesale, taking the far more important `sim/` boundary with it. Vanilla Zustand, no middleware — devtools middleware is opt-in-later; persist is unwanted (a session *is* the artifact; the Time Machine covers history).

---

## 10. Testing Requirements

Vitest, colocated `*.test.ts`. The sim being pure TS means every core test runs headless in Node with zero mocks.

| # | Layer | Test | What it proves |
|---|---|---|---|
| T1 | **Determinism (keystone)** | Two worlds, same config/seed, tick both 2,000× with the same event arrays; **[P11]** assert `hashParts(a)` deep-equals `hashParts(b)` at every 100th tick (component-wise, so a failure names the diverging component) | The entire Time Machine contract |
| T2 | **Replay equivalence** | Run live 1,500 ticks with a chaos scenario, recording hashes; `seek()` to assorted ticks; assert restored hash === recorded hash | Snapshot + event log + re-sim correctness end-to-end |
| T2b | **[P1] Live/replay event parity** | Inject events at arbitrary points during a live run; replay the same log; assert per-tick hash equality across the entire range | The step-0 event contract — that injection timing cannot influence history |
| T4b | **[P7] Forwarding fairness** | Saturate a link shared by a low-id and a high-id node for 2,000 ticks; assert both nodes' delivered counts are within a stated ratio | Tick-rotated visit order actually removes the starvation bias |
| T10 | **[P10] Arithmetic restriction** | Static check: `sim/` source contains no `Math.sin/cos/pow/exp/log/atan2`; assert every `baseLatency` is an integer after `createWorld` | Cross-engine hash stability |
| T3 | **Serialization** | `deserialize(serialize(w), config)` then hash-equal; and ticks-after-roundtrip equal ticks-without; **[P5][R11]** assert `routing`, `adjacency`, and `config` are absent from the byte stream and are rebuilt/reattached on restore; **[R2]** assert a corrupted version/field-count header is rejected rather than decoded | Snapshots capture all *non-derived* state (catches forgotten `rngState`-class bugs) |
| T4 | **Routing** | Hand-built 6-node graphs: shortest path known by inspection; fail a link, assert reroute; partition graph, assert `-1`; **[P2]** on a grid topology with deliberate equal-cost ties, walk `nextHop` from every src to every dst and assert termination within N hops (no forwarding loop) | Dijkstra + rebuild-on-dirty + structural loop-freedom |
| T5 | **Packet conservation** | After any N ticks: `spawned === delivered + dropped + inFlight + queued` using **[P19]**'s maintained `stats.queued`; once per run, assert that counter against a full walk of every node ring — otherwise a wrong counter would validate itself | No packet leaks in pool/queue logic; the counter is honest |
| T5b | **[P3] Pool liveness** | Saturate a bottleneck so upstream queues stall, run 5,000 ticks; assert free-slot count stabilizes above zero and `dropReason='ttl'` fires; fail a node with a non-empty queue and assert its slots return to the pool | The age-TTL backstop and queue-flush actually bound pool occupancy |
| T6 | **Congestion** | 2-node, capacity-1 link, spawn 10 packets/tick: assert queue growth then queue-full drops; assert delivery latency rises; **[P17]** saturate A→B only and assert B→A admission and `utilBA` are unaffected; **[P8]** assert a link of integer latency L delivers in exactly L ticks, not L+1 | Admission + queue model behaves; directional budgets are independent; latency is exact |
| T7 | **Chaos** | `regionOutage` expands to expected event list; overload cascade: saturate a link M ticks, assert self-degrade fires exactly at M | Vocabulary + emergent cascade rule |
| T8 | **Incident detector** | Scripted event sequence → expected incident open/close ticks; correlated failures within window → single `cascade`; **[P4]** after `reset()` + seek-with-observer, the rebuilt list matches the live run's list — **[P18]** *including identical `id` values*, which a counter-based id would fail | Detector logic, replay re-derivation, and id stability |
| T9 | **Render (thin)** | `fillBuffers` on a known 2-node world: assert packet xyz is correct at both endpoints of a link traversal; **[R10]** assert `packetSize=0` for unoccupied slots and `packetCount` equals the high-water mark. (Interpolation itself is now shader-side **[R1]** and is verified visually, not in Vitest.) | The one piece of render math that can silently rot |

**Explicitly NOT tested:** React components, the Three scene, Zustand wiring — visual/manual verification during development. Component tests for an instanced-mesh scene assert nothing real. `// ponytail: no component tests; add Playwright smoke test only if regressions actually recur`.

**CI gate:** T1, T2, and T2b are the merge gate. A change that breaks hash-equality is a broken feature by definition, even if it "looks fine".

---

## 11. Performance Requirements

Ordered by leverage. Items 1–4 are structural and MUST be built in from the start; items 5–6 are gated and MUST NOT be built until their gate trips.

| # | Item | Phase | Gate |
|---|---|---|---|
| 1 | **Instancing**: 3 draw calls total (§8) | 4 | structural — always |
| 2 | **Object pooling**: `packets` is a **[R15]** structure-of-arrays pool of `maxPackets` reused slots + free-list stack; zero allocation in steady-state ticking; pool exhaustion = spawn refusal + counter, not a crash. **[P3]** Both TTLs and queue-flush-on-failure are what keep the pool from filling permanently. **[R8]** Node queues are fixed `Int32Array` ring buffers — `Array.shift()` is O(n) and would run ~500k element moves per tick under full queues, i.e. only ever during the congestion scenarios the demo exists to show | 1 | structural — always |
| 3 | **SoA bridge buffers**: preallocated `Float32Array`s rewritten in place; also the future worker-transfer format. **[R1]** Packet buffers feed instanced `aPrev`/`aCurr` attributes and are uploaded at tick rate, not frame rate | 4 | structural — always |
| 4 | **Update scheduling**: fixed-tick accumulator with spiral-of-death guard (cap ticks-per-frame at 4, drop remainder); Zustand throttle 4 Hz; scrubber seek throttle 10 Hz | 4/5 | structural — always |
| 5 | **Staged routing recompute**: compute 100 Dijkstra destinations/tick into a shadow table, swap when complete | 6 | topology-event recompute stutter > ~30 ms observed. **[R5]** With the bucket queue a full sweep is ~5–10 ms, so this gate should now stay untripped; with a heap it trips on the first `node:fail` |
| 6 | **Web Worker**: sim off main thread; **[R6]** three rotating transferable buffer sets | 6 | main-thread tick p95 > 4 ms at target scale, **[P13]** or 60 fps not held at 4× speed |

**Frame budget (60 fps target, stated at 1× speed):** sim tick ≤ 4 ms **([R15] SoA columns and [P8] integer progress are what buy this at 10k packets)** · fillBuffers ≤ 1 ms · **[R1]** useFrame writes ≤ 0.5 ms · three.js render ≤ 6 ms. A dev-only HUD (drei `<Stats>` + tick-time readout in `simStore.stats`) MUST exist from Phase 4 onward so regressions are visible.

**[P13] The budget applies at 1× speed only** (≈ 0.5 ticks/frame at 30 tps / 60 fps). At 4×, steady state is 2 ticks/frame ≈ 8 ms of ticking, and the item-4 spiral guard's 4-tick cap is ~16 ms — blowing the frame on its own. **fps degradation above 2× is by design** while the sim runs on the main thread; restoring 60 fps at 4× is an explicit trigger for the item-6 worker gate, and is the clearest evidence for whether that worker is actually needed. **[R9]** fillBuffers is charged at most twice per frame regardless of batch size.

**[P5][R2]** Snapshot capture no longer serializes `routing`, `adjacency`, or `config`, and encodes packets as binary columns — together removing the periodic 10–20 ms `JSON.stringify` hitch that landed every K ticks and the 20–40 ms `JSON.parse` tax on every seek.

---

## 12. Implementation Phases

Each phase is independently implementable from this document. Phases MUST be done in order; each phase's acceptance criteria are the next phase's foundation.

---

### 12.0 Phase 0 — Scaffold

**Goal.** Runnable empty app + test runner. Nothing else.

**Files to create.** `package.json`, `vite.config.ts` (vitest config inline), `tsconfig.json` (`strict: true`), `.eslintrc.cjs` (dependency-boundary rules per §2.3, including `timeMachine/` ⊥ `chaos/`), `index.html`, `src/main.tsx`, `src/App.tsx` (renders "NEONPULSE" on black).

**Dependencies.** `react`, `react-dom`, `three`, `@react-three/fiber`, `@react-three/drei`, `zustand`; dev: `typescript`, `vite`, `@vitejs/plugin-react`, `vitest`, `eslint`. **No others.** No lodash, no date libs, no UI kits — plain CSS for panels.

**Acceptance criteria.**
- [ ] `npm run dev` serves the shell.
- [ ] `npm test` runs an empty-suite pass.
- [ ] `npm run build` succeeds.
- [ ] Lint fails on a deliberate `import three` inside `src/sim/`.
- [ ] **[P4]** Lint fails on a deliberate `import '../chaos/incidents'` inside `src/timeMachine/`.
- [ ] **[P14]** Lint fails on a deliberate value import of `../engine/simController` inside `src/state/`, and passes on `import type { SimController } from '../engine/simController'`.

**Risks.** None real. Keep under 30 minutes of work.

**Order.** package.json → configs → shell.

---

### 12.1 Phase 1 — Simulation Core

**Goal.** Headless deterministic network sim: topology, routing, traffic, packet movement, congestion, pooling. Provable by tests alone — no rendering.

**Files to create.** `src/sim/types.ts`, `rng.ts`, `graph.ts`, `routing.ts`, `traffic.ts`, `packets.ts`, `world.ts`, `hash.ts`; tests: `world.test.ts` (T1, T5, T5b), `routing.test.ts` (T4), `packets.test.ts` (T6).

**Public APIs.** Exactly §4 types and §5.1 signatures — including `tick(world, events)` **[P1]**, per-destination `recomputeRouting` **[P2]**, and `flushNodeQueue` **[P3]**. `applyEvent` handles all six `SimEvent` types in this phase (they are sim semantics, even though the log arrives in Phase 2).

**Dependencies.** None (pure TS). This is the point.

**Acceptance criteria.**
- [ ] T1 passes: same seed ⇒ identical hashes over 2,000 ticks, including runs with mid-stream events.
- [ ] T5 holds under congestion and failures.
- [ ] **[P3]** T5b passes: pool free-slot count stabilizes above zero over 5,000 ticks with a permanently stalled queue; failing a node with a non-empty queue returns every slot.
- [ ] T4 passes incl. reroute-after-failure, partitioned no-route, and **[P2]** the equal-cost-tie loop-freedom walk.
- [ ] T6 shows queue growth → drops → latency rise on a saturated link.
- [ ] **[P5]** `hash()` excludes `routing`; verified by mutating `routing` directly in a test and asserting the hash is unchanged.
- [ ] 2,000-tick run at target scale completes with steady-state tick ≤ 4 ms (logged in test output; not a hard CI failure — machine-dependent).
- [ ] Zero allocations in steady-state `tick` (spot-check via spawn/free counter test, not a heap profiler). **[R8]** Node queues are ring buffers; a grep for `.shift(` in `src/sim/` returns nothing.
- [ ] **[R5]** `recomputeRouting` uses a preallocated bucket queue; a full 500-destination sweep at target scale is measured and logged. Expected ~5–10 ms; > 30 ms means a heap crept in.
- [ ] **[R4]** Steady-state tick cost is measured and **recorded in the phase output** — Phase 2 derives K from it (§6.5).
- [ ] **[P7]** T4b passes: a low-id and a high-id node sharing a saturated link achieve comparable throughput.
- [ ] **[P8]** A link of integer latency L delivers in exactly L ticks; `progressTicks` is an integer column and no float accumulation appears in `stepPackets`.
- [ ] **[P10]** T10 passes: no transcendental in `sim/`; every `baseLatency` is an integer.
- [ ] **[P11]** T1 asserts on `hashParts`, not the scalar hash; a deliberately mutated single packet field names `packets` as the diverging component and nothing else.
- [ ] **[P17]** T6's directional case passes: saturating A→B leaves B→A admission and `utilBA` untouched.
- [ ] **[P19]** `stats.queued` matches a full ring walk at every checkpoint.
- [ ] **[R12]** `routing` is an `Int16Array`; `createWorld` asserts `nodeCount <= 32_767`.
- [ ] **[R15]** No `Packet` object is allocated during `tick`; `readPacket` is called only from tests and the Inspector.

**Risks.** *Nondeterminism creep* — highest risk of the project; mitigated by the hash test from day one and the ascending-id iteration rule. *Congestion tuning* — constants (queue sizes, capacities, EMA alpha, `packetMaxAge`) are guesses until rendering exists; keep them in one named-constants block in `packets.ts`, expect revisits in Phase 4. **[P3]** *`packetMaxAge` mistuned low* — packets expire during healthy traffic and delivery rate silently drops; T5b must assert healthy-traffic runs produce zero age-drops.

**Order.** types → rng → graph → routing (+tests) → world skeleton with tick order (step 0 first) → traffic → packets (+tests) → hash → determinism test last (it validates everything).

---

### 12.2 Phase 2 — Time Machine

**Goal.** Record, seek, replay, branch-on-edit. Still headless.

**Files to create.** `src/timeMachine/eventLog.ts`, `snapshots.ts`, `timeline.ts`, `src/sim/serialize.ts`; tests: `serialize.test.ts` (T3), `timeline.test.ts` (T2, T2b, branching).

**Public APIs.** §6.2 exactly, including the `ReplayObserver` parameter **[P4]**, the budgeted `SnapshotStore` constructor and `windowStart()` **[P6]**, and the throwing `append` contract **[P1]**.

**Dependencies.** Phase 1.

**Acceptance criteria.**
- [ ] T3: round-trip hash-equal, and future ticks identical to a never-serialized twin. **[P5][R11]** The byte stream contains no routing table, no adjacency, and no config; `routingDirty` is true after `deserialize`; the first tick rebuilds routing identically to the pre-serialization table; `adjacency` is rebuilt from `links`. **[R2]** Packets decode from binary columns; a corrupted header is rejected.
- [ ] T2 passes across a 1,500-tick chaos-laced run, seeking to ≥ 10 assorted ticks including tick 0 and the final tick.
- [ ] **[P1]** T2b passes: events injected at arbitrary live moments replay to per-tick-identical hashes. `EventLog.append` throws when given `e.tick <= world.tick`.
- [ ] **[P6][R4]** Seek to any tick **within the retained window** (`>= snapshots.windowStart()`) completes ≤ 250 ms **at the K derived from the Phase 1 measured tick cost**. The chosen K, the measurement behind it, and the resulting retained window in minutes are all recorded in the phase output. Seeks older than the window replay from the pinned tick-0 snapshot, set `status = 'seeking'`, report progress, and do not block the render loop.
- [ ] **[R2][R3][R15]** Measured snapshot size is within ~20% of §6.5's ~600 KB all-binary estimate. Capture cost is sub-millisecond and produces no visible frame hitch over a 5-minute run.
- [ ] **[P16]** The retention ladder holds: band A gives ≤250 ms seeks, band B ≤1 s, band C ≤4 s; total retained span exceeds 20 minutes inside the 64 MB budget; `fastWindowStart()` reports band A's floor.
- [ ] **[R14]** A tick with no scheduled events allocates nothing — `eventsAt` returns the shared frozen empty array.
- [ ] **[R15]** `deserialize` rebuilds `freeList` in ascending index order; a round-trip followed by 500 ticks matches a never-serialized twin component-wise (`hashParts`).
- [ ] **[P6]** `snapshots.bytesUsed()` never exceeds `snapshotBudgetBytes`; the tick-0 snapshot is never evicted; `windowStart()` advances as older snapshots are dropped.
- [ ] Branch test: seek back, inject new event, resume; future truncated; the branched timeline is itself deterministic (hash test on the branched run).

**Risks.** *Forgotten state in serialize* — the round-trip-then-tick test catches it; keep `World` flat and plain-data so `serialize` is near-mechanical. **[P5][R11]** *Over-exclusion* — `routing`, `adjacency`, and `config` are the only derived or immutable fields in `World`; the T3 rebuild assertion is what proves each exclusion is safe. **[P6]** *Retained window shrinks under load* — history depth is load-dependent by design; the UI must render the `windowStart` boundary rather than pretending all seeks are fast. **[R2]** *Codec drift* — adding a `Packet` field without updating the binary codec silently misaligns every column; the version/field-count header plus T3 catch it on the first run.

**Order.** derive K from Phase 1's measured tick cost **[R4]** → serialize with binary packet columns (+T3) **[R2]** → eventLog (+append contract test) → snapshots (budget + eviction tests) → timeline.seek with observer parameter (+T2, T2b) → truncate/branch (+test).

---

### 12.3 Phase 3 — Chaos Engine

**Goal.** Failure vocabulary, seeded scenarios, emergent cascade rule, incident detection. Still headless.

**Files to create.** `src/chaos/chaosEvents.ts`, `scenarios.ts`, `incidents.ts`; modify `src/sim/packets.ts` (overload-cascade rule in tick step 6); tests: `chaos.test.ts` (T7), `incidents.test.ts` (T8).

**Public APIs.** §7.2 exactly.

**Dependencies.** Phases 1–2 (scenarios feed the EventLog).

**Acceptance criteria.**
- [ ] All vocabulary constructors produce events that `applyEvent` consumes with visible state effect (assert per type).
- [ ] Overload cascade: saturating one link for M ticks flips it degraded at exactly tick M; a crafted topology shows ≥ 2-deep cascade — deterministically, hash-verified across two runs.
- [ ] `cascade-primer` reliably produces a cascade incident; `random-chaos` with a fixed seed produces an identical event list every run.
- [ ] Detector opens/closes incidents at expected ticks on a scripted sequence; correlated failures within the window merge into one `cascade`.
- [ ] **[P4][P18]** T8 replay parity: `detector.reset()` followed by a seek that passes `detector.onTick` as the `ReplayObserver` rebuilds an incident list identical to the live run, **`id` values included**. Ids are derived from `(startTick, kindOrdinal, primarySubjectId)`, never from a counter.

**Risks.** *Cascade tuning* — too-sensitive thresholds melt the whole network every run, too-dull ones never cascade; make M/threshold/degrade-factor named constants and give the crafted-topology test generous margins so tuning doesn't churn tests. *Detector over-cleverness* — three blunt rules only (outage, sustained-util, drop-spike); no anomaly-detection ambitions.

**Order.** chaosEvents (+tests) → cascade rule in sim (+test) → scenarios (+determinism test) → incidents (+T8 incl. replay parity).

---

### 12.4 Phase 4 — Rendering

**Goal.** The sim on screen: instanced nodes/links/packets, interpolated motion, the neon look, picking. First visible phase.

**Files to create.** `src/engine/simController.ts`, `bridge.ts`, `src/render/Scene.tsx`, `Nodes.tsx`, `Links.tsx`, `Packets.tsx`, `useSimFrame.ts`; wire into `App.tsx`; test: `bridge.test.ts` (T9 — fillBuffers math only).

**Public APIs.**
```ts
// engine/simController.ts — the ONLY owner of World
class SimController {
  constructor(config: SimConfig);
  start(): void; pause(): void; setSpeed(x: number): void; stepOnce(): void;

  // [P1] Stamps e.tick = world.tick + 1 and appends to the log. MUST NOT call
  // applyEvent directly — the event takes effect at step 0 of the next tick, on the
  // identical code path replay uses.
  inject(e: SimEvent): void;

  // [P4] MUST call detector.reset(), then timeline.seek(t, detector.onTick), then
  // replace its World reference wholesale with the returned world.
  seek(t: Tick): void;

  readonly buffers: RenderBuffers;    // render layer reads this, nothing else
  frame(nowMs: number): number;       // accumulator; returns interpolation alpha
}
// engine/bridge.ts — §8.1 exactly
```

**[P4]** `Timeline.seek` returns a **new** `World`; any component caching a `World` reference across a seek is a bug. Only `SimController` holds that reference.

**Dependencies.** Phases 1–3; three/R3F/drei (installed in Phase 0).

**Acceptance criteria.**
- [ ] Target scale renders at 60 fps on a mid-range GPU **at 1× speed** **[P13]**; exactly 3 scene draw calls (verified via `renderer.info` in the dev HUD).
- [ ] **[R1]** `renderer.info.render.triangles` is under ~50k at target scale. Packets use instanced position attributes with a shader-side `mix(aPrev, aCurr, uAlpha)`; no `Matrix4` is composed per packet and `useFrame`'s packet path writes only `uAlpha`.
- [ ] **[R7]** Node geometry is ≤ 80 triangles per instance.
- [ ] **[R10]** `InstancedMesh.count` tracks the pool high-water mark; unoccupied slots render at zero size; buffers remain slot-indexed (no compaction).
- [ ] **[R9]** At 4× speed, `fillBuffers` is called at most twice per frame (instrument with a per-frame counter in the dev HUD).
- [ ] **[P13]** fps at 2× and 4× is measured and recorded; degradation above 2× is expected and is the input to the §11 item-6 worker gate.
- [ ] Packets glide smoothly (interpolation visibly working at 0.5× speed).
- [ ] **[P12]** Scrubbing produces **no cross-screen packet streaking**: after a seek both buffers hold the restored tick and alpha is reset to 0.
- [ ] **[P17][R13]** Links render as two independently coloured half-segments; saturating one direction colours only that half.
- [ ] Node color reflects status, scale reflects queue load; link color ramps with per-direction utilization **[P17]**; injecting `node:fail` produces visible reroute + congestion shift **on the tick after injection** **[P1]**.
- [ ] Clicking a node selects it (highlight + `uiStore` updated); clicking empty space deselects.
- [ ] No React re-renders during steady-state running (verified once with React DevTools profiler).
- [ ] T9 passes.

**Risks.** *React-bypass discipline erodes* — tick state creeping into React craters fps; guarded by the no-re-renders acceptance check plus the throttled-store rule. **[R1]** *Reaching for stock materials and `instanceMatrix`* — the default path (`InstancedMesh` + `SphereGeometry` + `setMatrixAt`) is what every three.js example shows and it costs ~10.2M triangles and 38 MB/s of upload at this packet count; the sprite + attribute + shader-lerp path is mandatory, not a later optimization. No per-frame allocation in `useFrame` regardless. *Visual tuning sinkhole* — timebox the neon look: emissive materials + dark bg + additive packet blending; bloom explicitly deferred. **[P4]** *Stale World reference after seek* — the controller must replace, not mutate; a cached reference in the bridge or detector produces a UI that scrubs while the render shows the old timeline.

**Order.** bridge + test → simController (accumulator, no UI) → Scene/Nodes/Links (static world visible) → Packets + interpolation → status/utilization coloring → picking.

---

### 12.5 Phase 5 — UI & State

**Goal.** Control the thing: play/pause/speed, timeline scrubbing, chaos buttons, inspector, incident feed.

**Files to create.** `src/state/simStore.ts`, `uiStore.ts`, `src/ui/ControlBar.tsx`, `TimelineScrubber.tsx`, `Inspector.tsx`, `IncidentFeed.tsx`; wire panels into `App.tsx`.

**Public APIs.** §9.1 store shapes exactly. UI components take no props — they read stores. `simStore` actions delegate to the `SimController` instance.

**Dependencies.** Phases 1–4.

**Acceptance criteria.**
- [ ] Play/pause/speed (0.5–4×)/single-step all work; tick counter advances (throttled, no jitter jank).
- [ ] Scrubber: drag within the retained window → world visibly restores ≤ 250 ms; release → resume from there; scrubbing during live run pauses first.
- [ ] **[P6][P16]** The scrubber renders **three** zones — band A (fast, ≤250 ms), bands B/C (slower), and pre-window history — using `fastWindowStart()` and `windowStart()`. Dragging into a slower zone shows the seeking state with progress rather than freezing.
- [ ] Editing the past (seek back + inject chaos via button) truncates and rebuilds the timeline; scrubber extent updates.
- [ ] Chaos buttons: fail-selected-node, degrade-selected-link, region outage at selection, traffic burst; scenario dropdown loads and schedules a scenario's events.
- [ ] Inspector shows live-updating (4 Hz) detail for selected node (status, queue depth, throughput) or link (**[P17]** utilization per direction, capacity, integer latency). Packet detail is read through `readPacket` **[R15]**, never by holding a pool reference.
- [ ] Incident feed lists incidents live; clicking one seeks to its `startTick`. **[P18]** The click still resolves correctly after an intervening seek has rebuilt the list — ids are stable, so React keys and the pending selection survive.
- [ ] Plain CSS; no component library added.
- [ ] **[P14]** `simStore.init(controller)` is called exactly once from `App.tsx`; a unit test asserts an action called before `init` throws.

**Risks.** *Scrub-seek flooding* — throttle seeks to 10 Hz and coalesce to the latest target; seeking is synchronous main-thread work until Phase 6. **[P14]** *Store/controller wiring* — specified, not merely advised: `App.tsx` calls `simStore.init(controller)` once before any panel renders, `state/` uses `import type` only, and actions invoked before `init` throw (§2.3, §9.2). The failure mode this prevents is a store that imports the controller module and closes an `engine/ ⇄ state/` cycle.

**Order.** stores → ControlBar → TimelineScrubber → chaos buttons → Inspector → IncidentFeed.

---

### 12.6 Phase 6 — Performance Hardening

**Goal.** Hit the frame budget at target scale under worst case (cascade + 10k packets + scrubbing). **First: measure.** Every item is gated (§11 items 5–6); any item whose gate does not trip MUST be skipped.

**Files to create (conditional).** `src/engine/simWorker.ts` + `workerProtocol.ts` (worker gate); modifications to `simController.ts` (proxy mode) and `routing.ts` (staged recompute — routing gate).

**Public APIs (worker path).**
```ts
// workerProtocol.ts — discriminated-union messages
type ToWorker   = { t:'init'; config } | { t:'setSpeed'; x } | { t:'pause' } | { t:'play' }
                | { t:'inject'; e: SimEvent } | { t:'seek'; tick } | { t:'buffers'; buf } /* returned */;
type FromWorker = { t:'frame'; buffers: Transferable[]; tick; alpha }
                | { t:'stats'; stats; incidents } | { t:'seeked'; tick };
```
`SimController`'s public surface is **unchanged** — callers cannot tell which mode is live.

**[R6] Buffer rotation requires THREE sets, not two.** Interpolation means the main thread holds both `prev` and `curr` simultaneously while the worker writes the next tick; two sets would have the worker overwriting exactly the buffer the main thread still needs as `prev`, so packets would lerp from a stale tick or from garbage. On each `frame` message the main thread transfers its now-stale `prev` back to the worker and promotes `curr` to `prev`. Cost: one extra buffer set (~360 KB at target scale with R1's position-only layout).

**[R6] Message rate.** The worker MUST post one `frame` message **per tick** (≤30 Hz) — it has no frame clock. `useFrame` MUST tolerate any frame in which no new buffer arrived, and MUST check for a neutered (transferred-away) buffer before reading. `stats` and `incidents` messages MUST be throttled to the §9 UI rate (4 Hz); posting the incident array per tick structured-clones a growing object array 30 times a second.

**Dependencies.** Phases 1–5 complete and visually correct.

**Acceptance criteria.**
- [ ] Worst-case scenario (cascade-primer at target scale) holds ≥ 55 fps **at 1× speed** **[P13]**.
- [ ] **[P13]** If the worker is built: 60 fps held at 4× speed — the outcome this gate exists to buy.
- [ ] **[R6]** Three buffer sets rotate correctly: no frame reads a neutered buffer, and packets never lerp from a stale tick after a rotation. `frame` messages arrive at tick rate (≤30 Hz), `stats`/`incidents` at ≤4 Hz.
- [ ] If worker built: sim tick off main thread; scrub during heavy sim stays responsive; the full determinism + replay suite (T1, T2, T2b) passes identically through the worker protocol (same hashes as direct mode).
- [ ] If routing staging built: a topology event causes no frame > 20 ms.
- [ ] Dev HUD shows tick p95, fillBuffers time, draw calls, fps.

**Risks.** *Building it unnecessarily* — the biggest risk is doing this phase without measurements demanding it; Phase 1's ≤ 4 ms tick at target scale likely means the worker never earns its complexity. *Worker × Time Machine* — seeks must serialize through the message queue (coalesce in the worker, respond with `seeked`); the log and snapshots live inside the worker so there is one owner. **[R6]** *Transferable churn* — neutered-buffer bugs; the three-set rotation rule plus an assert on buffer byteLength catch them. Building this against the v2 two-set wording would produce interpolation corruption that only appears once the worker is live, after the ownership code is already written.

**Order.** measure (HUD first) → routing staging if gated → worker if gated → re-run full test suite through the worker protocol.

---

## 13. Cross-Phase Invariants

Every phase MUST preserve all six:

1. `sim/` imports nothing outside `sim/`; `timeMachine/` imports nothing from `chaos/`; `state/` imports no `engine/` **value** — `import type` only, with the controller injected via `simStore.init` **[P14]**. Lint-enforced (§2.3).
2. Same seed + same event log ⇒ same **component** hashes (`hashParts`, **[P11]**). CI-enforced — T1, T2, and T2b are the merge gate. **[P10]** Simulation arithmetic stays within exactly-specified IEEE operations so this holds across JS engines, not merely across runs.
3. Per-frame data never passes through React or Zustand.
4. All external influence on the sim flows through `SimEvent` + `EventLog`, applied **only** at step 0 of the tick (§5.2) — no side doors, no mid-tick mutation, or the Time Machine silently lies.
5. Snapshots contain no derived state and no immutable config. `routing` and `adjacency` are rebuilt, never restored; `config` lives once in the `SnapshotStore` **[R11]**; `freeList` is rebuilt ascending, never restored in place **[R15]** (§4.6, §6.2).
6. Constants that tune feel (capacities, thresholds, EMA alphas, `queueCapacity`, `packetMaxAge`) live in named-constant blocks, not inline literals — the physical feel of the sim will need tuning that code structure must not resist. **[R4]** `snapshotInterval` (K) is not among them: it is *derived* from measured tick cost, not tuned by feel (§6.5).

**Future extension boundary.** Any subsystem added later that influences the simulation — including an AI or agent layer, should one ever be scoped — MUST read `World` read-only and act exclusively by emitting `SimEvent`s into the `EventLog` under invariant 4. It MUST NOT be invoked from inside `tick()`, and its randomness MUST derive from a logged seed.

---

## 14. Review Closure Record

**No review item remains open.** Every recommendation from REVIEW_01_SPEC_PATCH.md (P1–P20) and REVIEW_02_PERF_PATCH.md (R1–R15) is applied as of v3.1. This section is kept as a record of what was decided and why, not as a backlog — nothing here needs doing.

### 14.1 REVIEW_01_SPEC_PATCH.md — architecture

| ID | Item | Landed in |
|---|---|---|
| P1–P6 | Must Fix: event ordering, destination-rooted routing, pool leaks, replay observer, derived state, retention budget | v2.0 |
| P7 | Tick-rotated node visit order | v3.1 — §5.2 step 5b, §5.3, T4b |
| P8 | Integer `progressTicks` replacing float `linkProgress` | v3.1 — §4.4, §4.9, §5.1 `effectiveLatency`, §5.2c, §8.1 |
| P9 | Serialize active packets only | **Superseded by R15** — SoA columns truncated at `highWater` plus an active mask achieve the same result more simply (§6.2) |
| P10 | Restrict sim arithmetic to exactly-specified IEEE ops | v3.1 — §4.9, §13 invariant 2, T10 |
| P11 | `hashParts()` component hashes; formal coverage set | v3.1 — §5.1, T1, §13 invariant 2 |
| P12 | Double-fill render buffers after seek | v3.1 — §8.1, §12.4 |
| P13 | Frame budget scoped to 1× | v3.0 |
| P14 | `state/` and `engine/` reconciled by injection | v3.0 addendum |
| P15 | Drop unused `world` param from `Timeline.seek` | v2.0 (incidental to P4) |
| P16 | Exponential snapshot retention ladder | v3.1 — §6.5, `fastWindowStart()`, §12.5 |
| P17 | Directional link capacity | v3.1 — §4.3, §5.2, §8.1, §8.4, T6. **Recorded honestly: rejected twice by review** (shared-medium semantics are legitimate; directional colouring was not a requirement) **and included at explicit direction.** Costs doubled link counters, a doubled `linkUtil` buffer, and split half-segment link geometry |
| P18 | Stable incident ids | v3.1 — §4.8, T8, §12.5 |
| P19 | `WorldStats.queued` | v3.1 — §4.6, T5 |
| P20 | AI extension boundary statement | v2.0 — §13 |

### 14.2 REVIEW_02_PERF_PATCH.md — performance

| ID | Item | Landed in |
|---|---|---|
| R1–R11 | Apply-Now set: point sprites, binary snapshots, corrected sizing, derived K, bucket queue, triple buffering, poly budgets, ring queues, frame-rate fills, high-water count, derived-state exclusion | v3.0 |
| R12 | `routing` as `Int16Array` | v3.1 — §4.6, §4.9, §12.1 |
| R13 | Link colours at tick rate; `linewidth` constraint recorded | v3.1 — §8.2, §8.4 |
| R14 | `eventsAt` returns a shared frozen empty array | v3.1 — §6.2, §5.2, §12.2 |
| R15 | Full SoA packet layout | v3.1 — §4.4, §4.6, §4.9, §5.1, §5.2c, §6.2, §8.1, §11 |

### 14.3 Standing constraints carried forward

Not open items — decisions that must not be quietly reversed during implementation.

- **Compaction of the packet render buffer stays rejected** (§8.4, R10). Dense indices are unstable across ticks and would break GPU interpolation.
- **`LineBasicMaterial` ignores `linewidth`** (§8.4, R13). Thick links require instanced quads and a re-budgeted Links draw call.
- **§11 items 5 and 6 remain gated** — staged routing recompute and the Web Worker are built only if their measured gates trip. With R5 bucket-queue routing, item 5 should stay untripped.
- **P17 directional modelling is an accepted cost, not a free win.** If asymmetric congestion never proves visually informative, reverting to a shared budget removes four counters and halves the link geometry.

---

*End of specification.*
