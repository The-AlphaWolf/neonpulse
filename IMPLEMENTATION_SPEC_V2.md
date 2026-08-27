# NEONPULSE Implementation Specification

| Field | Value |
|---|---|
| **Document** | IMPLEMENTATION_SPEC_V2.md |
| **Status** | Approved for implementation |
| **Version** | 2.0 |
| **Date** | 2026-08-27 |
| **Audience** | Implementing engineer (Claude Sonnet 5, Claude Code) |
| **Supersedes** | IMPLEMENTATION_SPEC.md v1.0 |
| **Changes** | Applies all six Must Fix patches from REVIEW_01_SPEC_PATCH.md (P1–P6). Should Fix and Nice-to-Have items remain **unapplied** — see §14. |

---

## Abstract

NEONPULSE is a deterministic, replayable 3D simulation of a packet-switched network — nodes route packets over links, congestion builds, failures cascade — rendered live in React Three Fiber, with a Time Machine to scrub history and a Chaos Engine to inject failures.

This document is the normative specification for its implementation. It defines the architecture, module boundaries, data model, algorithms, public APIs, testing requirements, performance requirements, and a phased implementation plan with acceptance criteria. It contains no production code; each phase is independently implementable from this document alone.

The key words **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** are to be interpreted as described in RFC 2119.

Text marked **[P*n*]** indicates a clause introduced or amended by design review #1.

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
14. [Deferred Review Items](#14-deferred-review-items)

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
| `state/` | `sim/` (types only) |
| `ui/` | `state/`, react |

**[P4]** `timeMachine/` MUST NOT import `chaos/`. The incident detector participates in replay only as an opaque observer callback supplied by `engine/` (§6.2, §6.3).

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
    │   ├── routing.ts            # per-destination Dijkstra next-hop tables; rebuild on topology events
    │   ├── traffic.ts            # deterministic packet spawn schedule from seed + config
    │   ├── packets.ts            # packet pool, per-tick movement, link queues, congestion, drops
    │   ├── world.ts              # createWorld / applyEvent / tick — composes the above
    │   ├── serialize.ts          # World ⇄ plain-JSON-able Snapshot state (excludes derived state)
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
    │   ├── Links.tsx             # LineSegments with vertex colors by utilization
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
  snapshotInterval: number;           // K ticks between snapshots, default 300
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
  queue: PacketId[];                  // packets waiting to be forwarded
  queueCapacity: number;
  processedThisTick: number;
}

export interface SimLink {
  id: LinkId;
  a: NodeId; b: NodeId;               // bidirectional
  status: LinkStatus;
  baseLatency: number;                // ticks to traverse when uncongested
  capacity: number;                   // packets admitted per tick
  utilization: number;                // rolling 0..1, drives congestion + link color
  admittedThisTick: number;
}
```

### 4.4 Packets

Pooled — see §11 item 2.

```ts
export type PacketStatus = 'queued' | 'in-flight' | 'delivered' | 'dropped' | 'pooled';

export interface Packet {
  id: PacketId;
  src: NodeId; dst: NodeId;
  status: PacketStatus;
  currentLink: LinkId | -1;           // -1 when queued at a node
  linkProgress: number;               // 0..1 along currentLink (sim-side, per tick)
  fromNode: NodeId;                   // travel direction on currentLink
  hops: number;
  ttl: number;
  bornAt: Tick;                       // [P3] also the age-based TTL reference
  diedAt: Tick | -1;
  dropReason: 'ttl' | 'queue-full' | 'no-route' | 'node-down' | null;
}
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
  adjacency: LinkId[][];              // node → incident links
  routing: Int32Array;                // [P5] DERIVED CACHE, NOT SNAPSHOTTED.
                                      // Flattened next-hop table [src * N + dst] → NodeId | -1.
                                      // Rebuilt from topology + status whenever routingDirty.
  routingDirty: boolean;              // set by topology events and by deserialize; consumed by tick
  packets: Packet[];                  // fixed-size pool, index === PacketId
  freeList: PacketId[];               // pooled packet indices
  activeBursts: { untilTick: Tick; srcRegion: NodeId; multiplier: number }[];
  stats: WorldStats;
}

export interface WorldStats {
  spawned: number; delivered: number; dropped: number; inFlight: number;
  avgLatencyTicks: number;            // exponential moving average
}
```

### 4.7 Time Machine Types

```ts
export interface Snapshot {
  tick: Tick;
  state: string;                      // JSON via serialize.ts; excludes derived state (§4.6)
  bytes: number;                      // [P6] state.length, for budget accounting
  hash: number;                       // hash(world) at capture time — replay verification
}
```

### 4.8 Incidents

Derived, NOT part of `World`; UI-facing.

```ts
export interface Incident {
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

- **Dense numeric IDs, not UUIDs.** Arrays instead of Maps everywhere; `routing` becomes one flat `Int32Array`. Tradeoff: v1 cannot delete nodes (only fail them). Acceptable — topology mutation is a non-goal (§1.3).
- **`rngState` inside `World`.** A snapshot MUST capture PRNG state or replay diverges. This is the classic determinism bug; putting it in the state makes it impossible to forget.
- **`Incident` outside `World`.** Incidents are derived observations. Keeping them out of world state keeps snapshots smaller and replay simpler — the detector re-derives them during replay (§6.3, §7.4).
- **[P5] `routing` inside `World` but outside snapshots.** It is a live cache for hot-path lookups, so it belongs in `World`; it is a pure function of topology and status, so serializing it would store a derived value that can silently disagree with its own inputs. Excluding it removes that failure class and the bulk of snapshot weight. See §6.6.
- **[P3] `bornAt` serves two TTLs.** Hop-count TTL bounds path length; age TTL (`packetMaxAge`) bounds wall-lifetime. Only the second bounds packets that never move.
- **`linkProgress` as a 0..1 float** advanced by deterministic per-tick increments (`1 / effectiveLatency`). Floats are deterministic when the operation sequence is identical, which fixed-tick guarantees.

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
// Ties MUST break toward the lower neighbor NodeId; the priority queue MUST break
// equal-key ties by lower NodeId.
function recomputeRouting(world: World): void;
function nextHop(world: World, at: NodeId, dst: NodeId): NodeId | -1;

// traffic.ts
function spawnTraffic(world: World): void;       // Poisson-ish via rngNext; respects activeBursts

// packets.ts
function stepPackets(world: World): void;        // queues → admission → movement → arrival
function allocPacket(world: World): PacketId | -1;
function freePacket(world: World, id: PacketId): void;
// [P3] Drops every packet queued at `node` with dropReason='node-down' and frees the
// slots. Called by applyEvent on node:fail. Same treatment for in-flight packets on a
// link receiving link:down.
function flushNodeQueue(world: World, node: NodeId): void;

// hash.ts
// [P5] MUST exclude `routing` from coverage — it is derived and is not snapshotted,
// so including it would make the §6.3 restore assertion fail by construction.
function hash(world: World): number;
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
     a. reset per-tick counters (admittedThisTick, processedThisTick)
     b. for each node (ascending id): dequeue up to node capacity;
        for each packet:
          [P3] if world.tick - p.bornAt > config.packetMaxAge → drop('ttl')
          nextHop lookup → target link;
          if no route → drop('no-route')
          if link.admittedThisTick >= capacity → stay queued (congestion)
          else admit: status='in-flight', linkProgress=0, admittedThisTick++
     c. for each active packet (ascending id): if in-flight,
        linkProgress += 1/effectiveLatency(link);
        if >= 1 → arrive at far node:
           node down → drop('node-down')
           node is dst → delivered; freePacket
           queue full → drop('queue-full')
           ttl exceeded → drop('ttl')
           else enqueue
  6. update link.utilization (EMA of admittedThisTick/capacity)
     + overload cascade rule (§7.3)
  7. update world.stats
```

**[P1]** Step 0 runs before `world.tick++`, so an event stamped tick T is applied at the top of the transition into tick T. The live path and the replay path invoke this identical code path with identical event arrays.

**[P3] `applyEvent` failure semantics.** `node:fail` MUST flush the node's queue (`flushNodeQueue`), dropping each packet with `dropReason='node-down'` and freeing its pool slot. `link:down` MUST do the same for packets in flight on that link. Without this, failed infrastructure strands packets that never advance, never age out by hop count, and never return to the pool.

### 5.3 Design Rationale

- **Ascending-id iteration, always.** Any unordered iteration (object key order, Map insertion order after mutation) is a nondeterminism landmine. Arrays + ascending index kill the whole bug class.
- **[P1] Events enter only at step 0.** A live injection that mutates the world at an arbitrary point inside the current tick produces a different world than a replay that applies the same event cleanly before the next tick — same log, two histories. Batching events into `tick()` costs one parameter and ≤33 ms of injection latency, and buys provable live/replay equivalence. This is the mechanism behind invariant §13.4.
- **[P2] Destination-rooted shortest-path trees.** Forwarding is hop-by-hop: a packet at intermediate node `v` consults `v`'s row, not its source's. Per-source trees agree with one another only under globally consistent tie-breaking; with equal-cost paths (common on grid topologies, and made common on any topology by `link:degrade` quantizing weights) inconsistent ties let `src` choose path A while `v` routes back through `src` — a forwarding loop that manifests as an unexplained TTL-drop baseline resembling a congestion bug. One tree per destination makes loop-freedom structural: every node reads the same tree. Cost is identical (N Dijkstra runs either way); the lower-NodeId tie-break rule additionally pins behavior for reproducibility.
- **[P3] Two independent TTLs.** Hop-count TTL only decrements on movement, so it cannot bound a packet that never moves. Under sustained congestion, upstream queues stop draining permanently and their packets hold pool slots forever; once the pool fills, `allocPacket` returns −1 and traffic generation silently stops while the network appears to heal into stillness. Conservation test T5 passes throughout — the packets are correctly counted as `queued` — so the leak would pass CI and surface only after minutes of runtime. The age backstop closes it in one comparison.
- **Congestion = admission control + finite queues, not flow equations.** Queue-full drops and admission backpressure produce visually convincing congestion collapse (queues grow → latency grows → TTL drops spike) with ~40 lines of logic. Fluid-flow or TCP window modeling adds nothing visible at this abstraction level. `// ponytail: admission-control congestion; swap in per-flow fairness only if a feature needs it`.
- **Routing recompute only on topology events** (`routingDirty`), not per tick. Dijkstra × 500 destinations on a 2k-edge graph is ~10–30 ms — fine occasionally, fatal per-tick. Tradeoff: routing ignores live congestion (packets do not route *around* congestion). Congestion-aware re-routing every T ticks MAY be added later as a periodic `routingDirty = true` — one line.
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
  eventsAt(tick: Tick): SimEvent[];                // events scheduled for exactly this tick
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

Plus in `sim/serialize.ts`: `serialize(world): string` / `deserialize(s): World`.

**[P5] Serialization contract.** `serialize` MUST NOT emit `routing`. `deserialize` MUST allocate `routing` at the correct size and set `routingDirty = true`, leaving the first tick to rebuild it.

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

### 6.4 Branching Semantics

Seeking backward then injecting a new event **truncates the future**: `log.truncateAfter(t)`, `snapshots.truncateAfter(t)`, resume live from `t`. Single linear timeline; no branch tree.

**[P1]** The injected event is stamped `tick = world.tick + 1` like any other, so a branch is created by the same mechanism as ordinary input.

### 6.5 Snapshot Retention & Sizing

**[P6]** Retention is governed by a **memory budget**, not a snapshot count.

- `SnapshotStore` holds serialized snapshots up to `config.snapshotBudgetBytes` (default 64 MB), evicting oldest-first. The **tick-0 snapshot is permanently pinned** and never evicted.
- Post-P5 a snapshot is roughly 400–700 KB at the scale target (dominated by the node/link/packet arrays; `routing`'s ~250k integers are gone). A 64 MB budget therefore retains on the order of 100–150 snapshots ≈ 30,000–45,000 ticks ≈ **17–25 minutes** of history at K=300 and 30 tps.
- Snapshot size scales with live packet count, so the retained window is **variable by design**: heavy load buys less history for the same memory. `windowStart()` reports the current floor and drives the scrubber's fast-seek region.
- Seeks with `target < windowStart()` replay from tick 0. At ~2–4 ms per tick this is seconds-to-minutes for a deep target; such seeks MUST set `simStore.status = 'seeking'`, report progress, and MUST NOT block the render loop.

For reference, the v1 design's fixed 40-snapshot ring covered 12,000 ticks ≈ 6.7 minutes — which is why the v1 acceptance criterion of "≤250 ms seek anywhere in a 20-minute session" was unachievable and has been rescoped in §12.2.

### 6.6 Design Rationale

- **Re-simulation over state diffs / reverse ticks.** Reverse simulation is a research project; diff logs double memory and create a second source of truth that drifts. Re-sim is ~50 lines and provably correct because determinism is independently tested (§10). Tradeoff: seek latency bounded by K within the retained window — tune `snapshotInterval` if scrubbing feels sticky.
- **[P5] Derived state stays out of snapshots.** `routing` is a pure function of topology plus node/link status, both already captured. Storing it duplicates a value that can never legitimately disagree with its inputs — until it does, at which point a snapshot replays into a different world than the live run produced. It was also the dominant cost: ~250k integers ≈ 1.5 MB of a ~2 MB snapshot and 5–15 ms of blocking `JSON.stringify` every 300 ticks, i.e. a periodic frame hitch every 10 seconds of a 60 fps demo. Recomputation costs one Dijkstra sweep (10–30 ms) per *seek*, where it is noise against the up-to-300 ticks of re-simulation already occurring.
- **[P6] Budgeted retention over fixed count.** Snapshot size varies with load, so a fixed count yields unpredictable memory while a fixed budget yields predictable memory and a variable — but honestly reported — history depth. Stating `windowStart()` in the API makes the fast/slow seek boundary a first-class fact the UI can render rather than a surprise.
- **Unbounded event log.** Events are tiny (~40 bytes) and are kept for the whole session; only snapshots are evicted.
- **No branching tree of timelines.** Single timeline with truncate-on-edit. A branch tree is a whole product feature nobody asked for.

---

## 7. Chaos Engine

### 7.1 Architecture

Chaos is **three thin pieces over the existing event pipeline** — not a subsystem:

1. **Vocabulary** (`chaosEvents.ts`) — typed constructors returning `SimEvent[]`, appended to the same `EventLog` as user actions. **Chaos is therefore replayable for free.**
2. **Scenarios** (`scenarios.ts`) — seeded scripts that pre-generate event schedules. A scenario MUST use its own PRNG instance, not the world's — scenario generation must not perturb sim randomness.
3. **Incident detector** (`incidents.ts`) — read-only observer, called by the controller after each tick **and passed to `Timeline.seek` as the replay observer** (§6.2). Watches transitions (node up→down, sustained utilization > 0.9, drop-rate spikes) and opens/closes `Incident` records. Groups correlated failures within a time window into a single `cascade` incident.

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
- **Overload cascade rule** (tick step 6): a link with `utilization > 0.95` sustained for `M` ticks flips itself to `degraded` (capacity halved), which can snowball. Cascades are thereby *emergent* rather than scripted — and deterministic, so replays reproduce them exactly.

### 7.4 Design Rationale

- **Emergent cascades over scripted ones.** The chaos module injects only *primary* failures; the sim produces secondary effects. More honest, less code, Time-Machine-consistent. Tradeoff: cascade tuning is indirect — thresholds (`M`, 0.95, degrade factor) MUST live as named constants in `packets.ts` for tuning.
- **[P4] Detector re-derivation is wired at the controller, not inside the seek loop.** `SimController.seek(t)` MUST call `detector.reset()` and then pass `detector.onTick` as the `ReplayObserver` to `Timeline.seek`, so the incident list is rebuilt across the replayed range and always matches the visible timeline position. Wiring it inside `timeMachine/` would force a `timeMachine → chaos` import, violating §2.3; snapshotting incidents into `World` would contradict §4.9's separation of derived state and inflate every snapshot. The callback is the only option that preserves both.

---

## 8. Rendering Architecture

### 8.1 The Bridge

`engine/bridge.ts` is the sim/render boundary. The renderer MUST NOT touch `World` directly.

```ts
interface RenderBuffers {
  // Double-buffered: [previous tick, current tick] for interpolation
  packetPos: [Float32Array, Float32Array];   // xyz × maxPackets
  packetActive: Uint8Array;                  // 0|1 per pool slot
  nodeStatus: Uint8Array;                    // enum per node
  nodeLoad: Float32Array;                    // queue fill 0..1
  linkUtil: Float32Array;                    // 0..1 per link
  tick: Tick;
}
function fillBuffers(world: World, buffers: RenderBuffers): void;  // after each tick: swap, then write
```

`fillBuffers` computes each packet's world-space xyz from `(link endpoints, fromNode, linkProgress)`. This exact buffer set becomes the transferable worker message in Phase 6 — the boundary is designed once and reused.

### 8.2 Render Loop

- `SimController` runs a `requestAnimationFrame` accumulator: `while (acc >= tickMs) { tick(...); acc -= tickMs }`, then `alpha = acc / tickMs`.
- `useSimFrame` (inside R3F `useFrame`): for each active packet, `pos = lerp(prevBuf, currBuf, alpha)` → write `InstancedMesh.instanceMatrix`. Nodes: per-instance color (status) and scale (load). Links: vertex colors from `linkUtil`. Set `needsUpdate` flags; nothing else re-renders.
- **React renders structure once.** The three components (`Nodes`, `Links`, `Packets`) mount one instanced object each and MUST NOT re-render on sim data. Only UI panels re-render, driven by throttled Zustand updates.

### 8.3 Interaction

- Node picking: raycast against the nodes `InstancedMesh` (`instanceId` → `NodeId`) → `uiStore.select(...)`.
- Packet picking: omitted in v1 — 10k moving instances raycast poorly; the Inspector lists packets at a selected node instead.
- Selection highlight: per-instance color write, not extra meshes.

### 8.4 Design Rationale

- **Instancing for everything.** 3 draw calls for the whole scene (nodes, links, packets) vs thousands. Non-negotiable at the scale target.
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

1. `SimController` writes `simStore` (status/tick/stats/incidents/windowStart). UI only calls its actions.
2. The render layer writes `uiStore` (picking) and reads it (highlight). It MUST NOT write `simStore`.
3. Per-frame data (positions, colors) MUST NOT pass through Zustand — bridge buffers only.

### 9.3 Design Rationale

Two stores instead of one keeps the write-frequency contract visible: `simStore` is controller-driven and throttled; `uiStore` is interaction-driven and instant. More than two is ceremony. Vanilla Zustand, no middleware — devtools middleware is opt-in-later; persist is unwanted (a session *is* the artifact; the Time Machine covers history).

---

## 10. Testing Requirements

Vitest, colocated `*.test.ts`. The sim being pure TS means every core test runs headless in Node with zero mocks.

| # | Layer | Test | What it proves |
|---|---|---|---|
| T1 | **Determinism (keystone)** | Two worlds, same config/seed, tick both 2,000× with the same event arrays; assert `hash(a) === hash(b)` at every 100th tick | The entire Time Machine contract |
| T2 | **Replay equivalence** | Run live 1,500 ticks with a chaos scenario, recording hashes; `seek()` to assorted ticks; assert restored hash === recorded hash | Snapshot + event log + re-sim correctness end-to-end |
| T2b | **[P1] Live/replay event parity** | Inject events at arbitrary points during a live run; replay the same log; assert per-tick hash equality across the entire range | The step-0 event contract — that injection timing cannot influence history |
| T3 | **Serialization** | `deserialize(serialize(w))` then hash-equal; and ticks-after-roundtrip equal ticks-without; **[P5]** assert `routing` is absent from the serialized string and is rebuilt on the first tick | Snapshots capture all *non-derived* state (catches forgotten `rngState`-class bugs) |
| T4 | **Routing** | Hand-built 6-node graphs: shortest path known by inspection; fail a link, assert reroute; partition graph, assert `-1`; **[P2]** on a grid topology with deliberate equal-cost ties, walk `nextHop` from every src to every dst and assert termination within N hops (no forwarding loop) | Dijkstra + rebuild-on-dirty + structural loop-freedom |
| T5 | **Packet conservation** | After any N ticks: `spawned === delivered + dropped + inFlight + queued` (test helper, and a dev-mode assert in `tick`) | No packet leaks in pool/queue logic |
| T5b | **[P3] Pool liveness** | Saturate a bottleneck so upstream queues stall, run 5,000 ticks; assert free-slot count stabilizes above zero and `dropReason='ttl'` fires; fail a node with a non-empty queue and assert its slots return to the pool | The age-TTL backstop and queue-flush actually bound pool occupancy |
| T6 | **Congestion** | 2-node, capacity-1 link, spawn 10 packets/tick: assert queue growth then queue-full drops; assert delivery latency rises | Admission + queue model behaves |
| T7 | **Chaos** | `regionOutage` expands to expected event list; overload cascade: saturate a link M ticks, assert self-degrade fires exactly at M | Vocabulary + emergent cascade rule |
| T8 | **Incident detector** | Scripted event sequence → expected incident open/close ticks; correlated failures within window → single `cascade`; **[P4]** after `reset()` + seek-with-observer, the rebuilt list matches the live run's list | Detector logic and replay re-derivation |
| T9 | **Render (thin)** | `fillBuffers` on a known 2-node world: assert packet xyz interpolates between node positions | The one piece of render math that can silently rot |

**Explicitly NOT tested:** React components, the Three scene, Zustand wiring — visual/manual verification during development. Component tests for an instanced-mesh scene assert nothing real. `// ponytail: no component tests; add Playwright smoke test only if regressions actually recur`.

**CI gate:** T1, T2, and T2b are the merge gate. A change that breaks hash-equality is a broken feature by definition, even if it "looks fine".

---

## 11. Performance Requirements

Ordered by leverage. Items 1–4 are structural and MUST be built in from the start; items 5–6 are gated and MUST NOT be built until their gate trips.

| # | Item | Phase | Gate |
|---|---|---|---|
| 1 | **Instancing**: 3 draw calls total (§8) | 4 | structural — always |
| 2 | **Object pooling**: `packets` is a fixed array of `maxPackets` reused slots + free list; zero allocation in steady-state ticking; pool exhaustion = spawn refusal + counter, not a crash. **[P3]** Both TTLs and queue-flush-on-failure are what keep the pool from filling permanently | 1 | structural — always |
| 3 | **SoA bridge buffers**: preallocated `Float32Array`s rewritten in place; also the future worker-transfer format | 4 | structural — always |
| 4 | **Update scheduling**: fixed-tick accumulator with spiral-of-death guard (cap ticks-per-frame at 4, drop remainder); Zustand throttle 4 Hz; scrubber seek throttle 10 Hz | 4/5 | structural — always |
| 5 | **Staged routing recompute**: compute 100 Dijkstra destinations/tick into a shadow table, swap when complete | 6 | topology-event recompute stutter > ~30 ms observed |
| 6 | **Web Worker**: sim off main thread; transferable ping-pong buffers | 6 | main-thread tick p95 > 4 ms at target scale |

**Frame budget (60 fps target):** sim tick ≤ 4 ms · fillBuffers ≤ 1 ms · useFrame writes ≤ 2 ms · three.js render ≤ 6 ms. A dev-only HUD (drei `<Stats>` + tick-time readout in `simStore.stats`) MUST exist from Phase 4 onward so regressions are visible.

**[P5]** Snapshot capture no longer serializes `routing`, removing the periodic multi-millisecond `JSON.stringify` hitch that previously landed every K ticks.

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
- [ ] Zero allocations in steady-state `tick` (spot-check via spawn/free counter test, not a heap profiler).

**Risks.** *Nondeterminism creep* — highest risk of the project; mitigated by the hash test from day one and the ascending-id iteration rule. *Congestion tuning* — constants (queue sizes, capacities, EMA alpha, `packetMaxAge`) are guesses until rendering exists; keep them in one named-constants block in `packets.ts`, expect revisits in Phase 4. **[P3]** *`packetMaxAge` mistuned low* — packets expire during healthy traffic and delivery rate silently drops; T5b must assert healthy-traffic runs produce zero age-drops.

**Order.** types → rng → graph → routing (+tests) → world skeleton with tick order (step 0 first) → traffic → packets (+tests) → hash → determinism test last (it validates everything).

---

### 12.2 Phase 2 — Time Machine

**Goal.** Record, seek, replay, branch-on-edit. Still headless.

**Files to create.** `src/timeMachine/eventLog.ts`, `snapshots.ts`, `timeline.ts`, `src/sim/serialize.ts`; tests: `serialize.test.ts` (T3), `timeline.test.ts` (T2, T2b, branching).

**Public APIs.** §6.2 exactly, including the `ReplayObserver` parameter **[P4]**, the budgeted `SnapshotStore` constructor and `windowStart()` **[P6]**, and the throwing `append` contract **[P1]**.

**Dependencies.** Phase 1.

**Acceptance criteria.**
- [ ] T3: round-trip hash-equal, and future ticks identical to a never-serialized twin. **[P5]** The serialized string contains no routing table; `routingDirty` is true after `deserialize`; the first tick rebuilds routing identically to the pre-serialization table.
- [ ] T2 passes across a 1,500-tick chaos-laced run, seeking to ≥ 10 assorted ticks including tick 0 and the final tick.
- [ ] **[P1]** T2b passes: events injected at arbitrary live moments replay to per-tick-identical hashes. `EventLog.append` throws when given `e.tick <= world.tick`.
- [ ] **[P6]** Seek to any tick **within the retained window** (`>= snapshots.windowStart()`) completes ≤ 250 ms. Seeks older than the window replay from the pinned tick-0 snapshot, set `status = 'seeking'`, report progress, and do not block the render loop.
- [ ] **[P6]** `snapshots.bytesUsed()` never exceeds `snapshotBudgetBytes`; the tick-0 snapshot is never evicted; `windowStart()` advances as older snapshots are dropped.
- [ ] Branch test: seek back, inject new event, resume; future truncated; the branched timeline is itself deterministic (hash test on the branched run).

**Risks.** *Forgotten state in serialize* — the round-trip-then-tick test catches it; keep `World` flat and plain-data so `serialize` is near-mechanical. **[P5]** *Over-exclusion* — excluding anything beyond `routing` risks dropping real state; `routing` is the only derived field in `World` and the T3 rebuild assertion is what proves the exclusion is safe. **[P6]** *Retained window shrinks under load* — history depth is load-dependent by design; the UI must render the `windowStart` boundary rather than pretending all seeks are fast.

**Order.** serialize (+T3) → eventLog (+append contract test) → snapshots (budget + eviction tests) → timeline.seek with observer parameter (+T2, T2b) → truncate/branch (+test).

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
- [ ] **[P4]** T8 replay parity: `detector.reset()` followed by a seek that passes `detector.onTick` as the `ReplayObserver` rebuilds an incident list identical to the live run's.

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
- [ ] Target scale renders at 60 fps on a mid-range GPU; exactly 3 scene draw calls (verified via `renderer.info` in the dev HUD).
- [ ] Packets glide smoothly (interpolation visibly working at 0.5× speed).
- [ ] Node color reflects status, scale reflects queue load; link color ramps with utilization; injecting `node:fail` produces visible reroute + congestion shift **on the tick after injection** **[P1]**.
- [ ] Clicking a node selects it (highlight + `uiStore` updated); clicking empty space deselects.
- [ ] No React re-renders during steady-state running (verified once with React DevTools profiler).
- [ ] T9 passes.

**Risks.** *React-bypass discipline erodes* — tick state creeping into React craters fps; guarded by the no-re-renders acceptance check plus the throttled-store rule. *instanceMatrix update cost* — 10k matrix writes per frame are fine only in one loop with preallocated `Object3D`/`Matrix4` scratch objects; no per-frame allocation in `useFrame`. *Visual tuning sinkhole* — timebox the neon look: emissive materials + dark bg + additive packet blending; bloom explicitly deferred. **[P4]** *Stale World reference after seek* — the controller must replace, not mutate; a cached reference in the bridge or detector produces a UI that scrubs while the render shows the old timeline.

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
- [ ] **[P6]** The scrubber visually distinguishes the retained window from older history, and dragging into older history shows the `'seeking'` state with progress rather than freezing.
- [ ] Editing the past (seek back + inject chaos via button) truncates and rebuilds the timeline; scrubber extent updates.
- [ ] Chaos buttons: fail-selected-node, degrade-selected-link, region outage at selection, traffic burst; scenario dropdown loads and schedules a scenario's events.
- [ ] Inspector shows live-updating (4 Hz) detail for selected node (status, queue depth, throughput) or link (utilization, capacity, latency).
- [ ] Incident feed lists incidents live; clicking one seeks to its `startTick`.
- [ ] Plain CSS; no component library added.

**Risks.** *Scrub-seek flooding* — throttle seeks to 10 Hz and coalesce to the latest target; seeking is synchronous main-thread work until Phase 6. *Store/controller circular imports* — the controller is created once and handed to stores via a one-time `init(controller)` action; keep stores free of engine imports at module top level. (See §14 item P14 — the §2.3 table still needs amending to say so.)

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
`SimController`'s public surface is **unchanged** — callers cannot tell which mode is live. Ping-pong transferable buffers: worker owns one set, main owns the other, swap on each frame message.

**Dependencies.** Phases 1–5 complete and visually correct.

**Acceptance criteria.**
- [ ] Worst-case scenario (cascade-primer at target scale) holds ≥ 55 fps.
- [ ] If worker built: sim tick off main thread; scrub during heavy sim stays responsive; the full determinism + replay suite (T1, T2, T2b) passes identically through the worker protocol (same hashes as direct mode).
- [ ] If routing staging built: a topology event causes no frame > 20 ms.
- [ ] Dev HUD shows tick p95, fillBuffers time, draw calls, fps.

**Risks.** *Building it unnecessarily* — the biggest risk is doing this phase without measurements demanding it; Phase 1's ≤ 4 ms tick at target scale likely means the worker never earns its complexity. *Worker × Time Machine* — seeks must serialize through the message queue (coalesce in the worker, respond with `seeked`); the log and snapshots live inside the worker so there is one owner. *Transferable churn* — neutered-buffer bugs; the ping-pong ownership rule plus an assert on buffer byteLength catch them.

**Order.** measure (HUD first) → routing staging if gated → worker if gated → re-run full test suite through the worker protocol.

---

## 13. Cross-Phase Invariants

Every phase MUST preserve all six:

1. `sim/` imports nothing outside `sim/`; `timeMachine/` imports nothing from `chaos/`. Lint-enforced (§2.3).
2. Same seed + same event log ⇒ same hashes. CI-enforced — T1, T2, and T2b are the merge gate.
3. Per-frame data never passes through React or Zustand.
4. All external influence on the sim flows through `SimEvent` + `EventLog`, applied **only** at step 0 of the tick (§5.2) — no side doors, no mid-tick mutation, or the Time Machine silently lies.
5. Snapshots contain no derived state. `routing` is rebuilt, never restored (§4.6, §6.2).
6. Constants that tune feel (capacities, thresholds, EMA alphas, snapshot interval, `packetMaxAge`) live in named-constant blocks, not inline literals — the physical feel of the sim will need tuning that code structure must not resist.

**Future extension boundary.** Any subsystem added later that influences the simulation — including an AI or agent layer, should one ever be scoped — MUST read `World` read-only and act exclusively by emitting `SimEvent`s into the `EventLog` under invariant 4. It MUST NOT be invoked from inside `tick()`, and its randomness MUST derive from a logged seed.

---

## 14. Deferred Review Items

The following recommendations from REVIEW_01_SPEC_PATCH.md are **not applied** in v2 and remain open. They are recorded here so they are neither lost nor silently re-litigated.

| ID | Item | Impact | Notes |
|---|---|---|---|
| P7 | Tick-rotated node iteration to remove low-id starvation bias | Important | Before Phase 1 sign-off |
| P8 | Integer `progressTicks` replacing float `linkProgress` accumulation | Important | Before Phase 1 sign-off; touches §4.4, §5.2c, §8.1 |
| P9 | Serialize active packets only; rebuild `freeList` ascending | Important | **Requires P11 first** (free-list hashing) |
| P10 | Restrict sim arithmetic to exactly-specified IEEE ops; integer latencies | Important | Before Phase 1 sign-off |
| P11 | `hashParts()` component hashes; formal hash coverage set | Important | Partially applied: `routing` exclusion landed with P5 (§5.1, §12.1). The component-hash split and the pooled-slot/`freeList` coverage rules are still open |
| P12 | Double-fill render buffers after seek (packet streaking) | Important | Before Phase 4 |
| P13 | Scope frame budget to 1×; state fps degradation above 2× | Important | Before Phase 4 |
| P14 | Amend §2.3 to permit `state/ → engine/` via `init(controller)` | Minor | §2.3 still contradicts §9.1 |
| P15 | Drop the unused `world` parameter from `Timeline.seek` | Minor | **Applied incidentally** with P4's signature change (§6.2) |
| P16 | Exponential snapshot retention ladder | Minor | Only if session depth becomes a complaint |
| P17 | Directional link capacity | Minor | Rejected unless directional coloring becomes a requirement |
| P18 | Stable incident ids across replays | Minor | Affects §12.5 click-to-seek |
| P19 | `WorldStats.queued` counter | Minor | T5 currently must walk all nodes |
| P20 | AI extension boundary statement | Minor | **Applied** — see §13 "Future extension boundary" |

---

*End of specification.*
