# NEONPULSE Implementation Specification

| Field | Value |
|---|---|
| **Document** | IMPLEMENTATION_SPEC.md |
| **Status** | Approved for implementation |
| **Version** | 1.0 |
| **Date** | 2026-08-27 |
| **Audience** | Implementing engineer (Claude Sonnet 5, Claude Code) |
| **Supersedes** | BLUEPRINT.md (same decisions, normative form) |

---

## Abstract

NEONPULSE is a deterministic, replayable 3D simulation of a packet-switched network — nodes route packets over links, congestion builds, failures cascade — rendered live in React Three Fiber, with a Time Machine to scrub history and a Chaos Engine to inject failures.

This document is the normative specification for its implementation. It defines the architecture, module boundaries, data model, algorithms, public APIs, testing requirements, performance requirements, and a phased implementation plan with acceptance criteria. It contains no production code; each phase is independently implementable from this document alone.

The key words **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** are to be interpreted as described in RFC 2119.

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
   - 6.5 [Design Rationale](#65-design-rationale)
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

---

## 2. System Architecture

### 2.1 Architectural Decisions

Each decision below is binding. The tradeoff column records what was consciously accepted.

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
                                                 │  └───────────────────┘
┌────────────────────────────────────────────────▼───────────────┐
│  sim/  (pure TS — no React, no Three, no Date, no Math.random) │
│  world · graph · routing · packets/congestion · traffic · rng  │
│  createWorld(cfg) · applyEvent(w,e) · tick(w) · hash(w)        │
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

---

## 3. Project Structure

### 3.1 File Tree

```
neonpulse/
├── IMPLEMENTATION_SPEC.md        # this document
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
    │   ├── routing.ts            # Dijkstra all-sources next-hop tables; recompute on topology events
    │   ├── traffic.ts            # deterministic packet spawn schedule from seed + config
    │   ├── packets.ts            # packet pool, per-tick movement, link queues, congestion, drops
    │   ├── world.ts              # createWorld / applyEvent / tick — composes the above
    │   ├── serialize.ts          # World ⇄ plain-JSON-able Snapshot state
    │   └── hash.ts               # deterministic FNV-1a hash of world state (test oracle)
    │
    ├── timeMachine/
    │   ├── eventLog.ts           # append-only log of external SimEvents, indexed by tick
    │   ├── snapshots.ts          # ring buffer of serialized snapshots every K ticks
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

The following MUST NOT be added without an explicit requirement: `utils/`, `constants/`, or `hooks/` grab-bag directories; a config system beyond `SimConfig`; a plugin architecture; a topology editor.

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
  snapshotInterval: number;           // K ticks between snapshots, default 300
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
  bornAt: Tick;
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

### 4.6 World State

```ts
export interface World {
  config: SimConfig;
  tick: Tick;
  rngState: number;                   // PRNG state is part of world state — required for replay
  nodes: SimNode[];                   // index === NodeId
  links: SimLink[];                   // index === LinkId
  adjacency: LinkId[][];              // node → incident links
  routing: Int32Array;                // flattened next-hop table [src * N + dst] → NodeId | -1
  routingDirty: boolean;              // set by topology events, consumed by tick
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
  state: string;                      // JSON via serialize.ts (typed arrays encoded as number[])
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
- **`Incident` outside `World`.** Incidents are derived observations. Keeping them out of world state keeps snapshots smaller and replay simpler — the detector re-derives them during replay for free.
- **`linkProgress` as a 0..1 float** advanced by deterministic per-tick increments (`1 / effectiveLatency`). Floats are deterministic when the operation sequence is identical, which fixed-tick guarantees.

---

## 5. Simulation Engine

### 5.1 Public API

`sim/world.ts`:

```ts
function createWorld(config: SimConfig): World;
function applyEvent(world: World, event: SimEvent): void;   // mutates; topology events set routingDirty
function tick(world: World): void;                          // mutates; advances exactly one tick
```

Per-module APIs:

```ts
// rng.ts — mulberry32. Small, fast, good enough for simulation (not crypto).
function rngNext(world: World): number;          // advances world.rngState, returns [0,1)

// graph.ts
function generateTopology(config: SimConfig, world: World): void;  // nodes, links, adjacency, positions

// routing.ts
function recomputeRouting(world: World): void;   // Dijkstra from every node; weight = baseLatency
                                                 // × status penalty; down links/nodes excluded
function nextHop(world: World, at: NodeId, dst: NodeId): NodeId | -1;

// traffic.ts
function spawnTraffic(world: World): void;       // Poisson-ish via rngNext; respects activeBursts

// packets.ts
function stepPackets(world: World): void;        // queues → admission → movement → arrival
function allocPacket(world: World): PacketId | -1;
function freePacket(world: World, id: PacketId): void;
```

### 5.2 Tick Algorithm

The step order below is normative. **Order IS the determinism contract** — implementations MUST NOT reorder steps or iterate collections in anything other than ascending id order.

```
tick(world):
  1. world.tick++
  2. expire finished activeBursts
  3. if world.routingDirty → recomputeRouting(world); clear flag
  4. spawnTraffic(world)          — new packets enter src node queues
  5. stepPackets(world):
     a. reset per-tick counters (admittedThisTick, processedThisTick)
     b. for each node (ascending id): dequeue up to node capacity;
        for each packet: nextHop lookup → target link;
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

### 5.3 Design Rationale

- **Ascending-id iteration, always.** Any unordered iteration (object key order, Map insertion order after mutation) is a nondeterminism landmine. Arrays + ascending index kill the whole bug class.
- **Congestion = admission control + finite queues, not flow equations.** Queue-full drops and admission backpressure produce visually convincing congestion collapse (queues grow → latency grows → TTL drops spike) with ~40 lines of logic. Fluid-flow or TCP window modeling adds nothing visible at this abstraction level. `// ponytail: admission-control congestion; swap in per-flow fairness only if a feature needs it`.
- **Routing recompute only on topology events** (`routingDirty`), not per tick. Dijkstra × 500 sources on a 2k-edge graph is ~10–30 ms — fine occasionally, fatal per-tick. Tradeoff: routing ignores live congestion (packets do not route *around* congestion). Congestion-aware re-routing every T ticks MAY be added later as a periodic `routingDirty = true` — one line.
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
  append(e: SimEvent): void;                       // must be ≥ current tick; log is append-only
  eventsAt(tick: Tick): SimEvent[];                // events scheduled for exactly this tick
  eventsInRange(from: Tick, to: Tick): SimEvent[];
  truncateAfter(tick: Tick): void;                 // branch: seek back + new input discards future
}

// timeMachine/snapshots.ts
class SnapshotStore {
  capture(world: World): void;                     // serialize + hash; every K ticks
  nearestAtOrBefore(tick: Tick): Snapshot | null;
  truncateAfter(tick: Tick): void;
}

// timeMachine/timeline.ts
class Timeline {
  constructor(log: EventLog, snapshots: SnapshotStore);
  seek(world: World, target: Tick): World;         // restore + fast-forward; returns restored world
  maxTick(): Tick;                                 // extent for the scrubber
  onTick(world: World): void;                      // called by controller after each live tick:
                                                   // captures snapshot when tick % K === 0
}
```

Plus in `sim/serialize.ts`: `serialize(world): string` / `deserialize(s): World`.

### 6.3 Seek Algorithm

```
seek(target):
  snap = snapshots.nearestAtOrBefore(target)     // guaranteed: tick-0 snapshot always exists
  world = deserialize(snap.state)
  assert hash(world) === snap.hash               // corruption / nondeterminism guard
  while world.tick < target:
    for e of log.eventsAt(world.tick + 1): applyEvent(world, e)
    tick(world)
  return world
```

Worst-case seek cost = K ticks of simulation (K=300 ≈ 10 s of sim time, well under one second of wall time at the expected tick cost). The scrubbing UI MUST throttle seeks to ~10 Hz.

### 6.4 Branching Semantics

Seeking backward then injecting a new event **truncates the future**: `log.truncateAfter(t)`, `snapshots.truncateAfter(t)`, resume live from `t`. Single linear timeline; no branch tree.

### 6.5 Design Rationale

- **Re-simulation over state diffs / reverse ticks.** Reverse simulation is a research project; diff logs double memory and create a second source of truth that drifts. Re-sim is ~50 lines and provably correct because determinism is independently tested (§10). Tradeoff: seek latency bounded by K — tune `snapshotInterval` if scrubbing feels sticky.
- **Ring buffer of snapshots, unbounded event log.** Events are tiny (~40 bytes); snapshots are ~1–2 MB serialized at target scale. Keep the last ~40 snapshots (≈ 20 min of history) plus the tick-0 snapshot pinned; seeks earlier than the ring replay from tick 0. Events are kept forever within a session.
- **No branching tree of timelines.** Single timeline with truncate-on-edit. A branch tree is a whole product feature nobody asked for.

---

## 7. Chaos Engine

### 7.1 Architecture

Chaos is **three thin pieces over the existing event pipeline** — not a subsystem:

1. **Vocabulary** (`chaosEvents.ts`) — typed constructors returning `SimEvent[]`, appended to the same `EventLog` as user actions. **Chaos is therefore replayable for free.**
2. **Scenarios** (`scenarios.ts`) — seeded scripts that pre-generate event schedules. A scenario MUST use its own PRNG instance, not the world's — scenario generation must not perturb sim randomness.
3. **Incident detector** (`incidents.ts`) — read-only observer, called by the controller after each tick. Watches transitions (node up→down, sustained utilization > 0.9, drop-rate spikes) and opens/closes `Incident` records. Groups correlated failures within a time window into a single `cascade` incident.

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
  onTick(world: World): void;         // called after each tick (live AND during replay)
  reset(): void;                      // on seek, before replaying forward
  readonly incidents: Incident[];
}
```

### 7.3 Propagation Rules

Cascading behavior is simulation physics and lives in `sim/`, not `chaos/`:

- Node fails → its links stop admitting (tick step 5b) → `routingDirty` → reroute → surviving paths absorb load → utilization climbs → queues fill → drops spike.
- **Overload cascade rule** (tick step 6): a link with `utilization > 0.95` sustained for `M` ticks flips itself to `degraded` (capacity halved), which can snowball. Cascades are thereby *emergent* rather than scripted — and deterministic, so replays reproduce them exactly.

### 7.4 Design Rationale

- **Emergent cascades over scripted ones.** The chaos module injects only *primary* failures; the sim produces secondary effects. More honest, less code, Time-Machine-consistent. Tradeoff: cascade tuning is indirect — thresholds (`M`, 0.95, degrade factor) MUST live as named constants in `packets.ts` for tuning.
- **Detector is derived and stateless-per-replay.** During a seek/replay the controller re-runs the detector, so the incident feed always matches the visible timeline position.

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

- `SimController` runs a `requestAnimationFrame` accumulator: `while (acc >= tickMs) { tick(); acc -= tickMs }`, then `alpha = acc / tickMs`.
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

1. `SimController` writes `simStore` (status/tick/stats/incidents). UI only calls its actions.
2. The render layer writes `uiStore` (picking) and reads it (highlight). It MUST NOT write `simStore`.
3. Per-frame data (positions, colors) MUST NOT pass through Zustand — bridge buffers only.

### 9.3 Design Rationale

Two stores instead of one keeps the write-frequency contract visible: `simStore` is controller-driven and throttled; `uiStore` is interaction-driven and instant. More than two is ceremony. Vanilla Zustand, no middleware — devtools middleware is opt-in-later; persist is unwanted (a session *is* the artifact; the Time Machine covers history).

---

## 10. Testing Requirements

Vitest, colocated `*.test.ts`. The sim being pure TS means every core test runs headless in Node with zero mocks.

| # | Layer | Test | What it proves |
|---|---|---|---|
| T1 | **Determinism (keystone)** | Two worlds, same config/seed, tick both 2,000× injecting the same events; assert `hash(a) === hash(b)` at every 100th tick | The entire Time Machine contract |
| T2 | **Replay equivalence** | Run live 1,500 ticks with a chaos scenario, recording hashes; `seek()` to assorted ticks; assert restored hash === recorded hash | Snapshot + event log + re-sim correctness end-to-end |
| T3 | **Serialization** | `deserialize(serialize(w))` then hash-equal; and ticks-after-roundtrip equal ticks-without | Snapshots capture *all* state (catches forgotten `rngState`-class bugs) |
| T4 | **Routing** | Hand-built 6-node graphs: shortest path known by inspection; fail a link, assert reroute; partition graph, assert `-1` (no route) | Dijkstra + rebuild-on-dirty |
| T5 | **Packet conservation** | After any N ticks: `spawned === delivered + dropped + inFlight + queued` (test helper, and a dev-mode assert in `tick`) | No packet leaks in pool/queue logic |
| T6 | **Congestion** | 2-node, capacity-1 link, spawn 10 packets/tick: assert queue growth then queue-full drops; assert delivery latency rises | Admission + queue model behaves |
| T7 | **Chaos** | `regionOutage` expands to expected event list; overload cascade: saturate a link M ticks, assert self-degrade fires exactly at M | Vocabulary + emergent cascade rule |
| T8 | **Incident detector** | Scripted event sequence → expected incident open/close ticks; correlated failures within window → single `cascade` | Detector logic |
| T9 | **Render (thin)** | `fillBuffers` on a known 2-node world: assert packet xyz interpolates between node positions | The one piece of render math that can silently rot |

**Explicitly NOT tested:** React components, the Three scene, Zustand wiring — visual/manual verification during development. Component tests for an instanced-mesh scene assert nothing real. `// ponytail: no component tests; add Playwright smoke test only if regressions actually recur`.

**CI gate:** T1 and T2 are the merge gate. A change that breaks hash-equality is a broken feature by definition, even if it "looks fine".

---

## 11. Performance Requirements

Ordered by leverage. Items 1–4 are structural and MUST be built in from the start; items 5–6 are gated and MUST NOT be built until their gate trips.

| # | Item | Phase | Gate |
|---|---|---|---|
| 1 | **Instancing**: 3 draw calls total (§8) | 4 | structural — always |
| 2 | **Object pooling**: `packets` is a fixed array of `maxPackets` reused slots + free list; zero allocation in steady-state ticking; pool exhaustion = spawn refusal + counter, not a crash | 1 | structural — always |
| 3 | **SoA bridge buffers**: preallocated `Float32Array`s rewritten in place; also the future worker-transfer format | 4 | structural — always |
| 4 | **Update scheduling**: fixed-tick accumulator with spiral-of-death guard (cap ticks-per-frame at 4, drop remainder); Zustand throttle 4 Hz; scrubber seek throttle 10 Hz | 4/5 | structural — always |
| 5 | **Staged routing recompute**: compute 100 Dijkstra sources/tick into a shadow table, swap when complete | 6 | topology-event recompute stutter > ~30 ms observed |
| 6 | **Web Worker**: sim off main thread; transferable ping-pong buffers | 6 | main-thread tick p95 > 4 ms at target scale |

**Frame budget (60 fps target):** sim tick ≤ 4 ms · fillBuffers ≤ 1 ms · useFrame writes ≤ 2 ms · three.js render ≤ 6 ms. A dev-only HUD (drei `<Stats>` + tick-time readout in `simStore.stats`) MUST exist from Phase 4 onward so regressions are visible.

---

## 12. Implementation Phases

Each phase is independently implementable from this document. Phases MUST be done in order; each phase's acceptance criteria are the next phase's foundation.

---

### 12.0 Phase 0 — Scaffold

**Goal.** Runnable empty app + test runner. Nothing else.

**Files to create.** `package.json`, `vite.config.ts` (vitest config inline), `tsconfig.json` (`strict: true`), `.eslintrc.cjs` (dependency-boundary rule: `sim/**` may not import react/three/other layers), `index.html`, `src/main.tsx`, `src/App.tsx` (renders "NEONPULSE" on black).

**Dependencies.** `react`, `react-dom`, `three`, `@react-three/fiber`, `@react-three/drei`, `zustand`; dev: `typescript`, `vite`, `@vitejs/plugin-react`, `vitest`, `eslint`. **No others.** No lodash, no date libs, no UI kits — plain CSS for panels.

**Acceptance criteria.**
- [ ] `npm run dev` serves the shell.
- [ ] `npm test` runs an empty-suite pass.
- [ ] `npm run build` succeeds.
- [ ] Lint fails on a deliberate `import three` inside `src/sim/`.

**Risks.** None real. Keep under 30 minutes of work.

**Order.** package.json → configs → shell.

---

### 12.1 Phase 1 — Simulation Core

**Goal.** Headless deterministic network sim: topology, routing, traffic, packet movement, congestion, pooling. Provable by tests alone — no rendering.

**Files to create.** `src/sim/types.ts`, `rng.ts`, `graph.ts`, `routing.ts`, `traffic.ts`, `packets.ts`, `world.ts`, `hash.ts`; tests: `world.test.ts` (T1, T5), `routing.test.ts` (T4), `packets.test.ts` (T6).

**Public APIs.** Exactly §4 types and §5.1 signatures. `applyEvent` handles all six `SimEvent` types in this phase (they are sim semantics, even though the log arrives in Phase 2).

**Dependencies.** None (pure TS). This is the point.

**Acceptance criteria.**
- [ ] T1 passes: same seed ⇒ identical hashes over 2,000 ticks, including runs with mid-stream `applyEvent` calls.
- [ ] T5 holds under congestion and failures.
- [ ] T4 passes incl. reroute-after-failure and partitioned no-route.
- [ ] T6 shows queue growth → drops → latency rise on a saturated link.
- [ ] 2,000-tick run at target scale completes with steady-state tick ≤ 4 ms (logged in test output; not a hard CI failure — machine-dependent).
- [ ] Zero allocations in steady-state `tick` (spot-check via spawn/free counter test, not a heap profiler).

**Risks.** *Nondeterminism creep* — highest risk of the project; mitigated by the hash test from day one and the ascending-id iteration rule. *Congestion tuning* — constants (queue sizes, capacities, EMA alpha) are guesses until rendering exists; keep them in one named-constants block in `packets.ts`, expect revisits in Phase 4.

**Order.** types → rng → graph → routing (+tests) → world skeleton with tick order → traffic → packets (+tests) → hash → determinism test last (it validates everything).

---

### 12.2 Phase 2 — Time Machine

**Goal.** Record, seek, replay, branch-on-edit. Still headless.

**Files to create.** `src/timeMachine/eventLog.ts`, `snapshots.ts`, `timeline.ts`, `src/sim/serialize.ts`; tests: `serialize.test.ts` (T3), `timeline.test.ts` (T2, branching).

**Public APIs.** §6.2 exactly.

**Dependencies.** Phase 1.

**Acceptance criteria.**
- [ ] T3: round-trip hash-equal, and future ticks identical to a never-serialized twin.
- [ ] T2 passes across a 1,500-tick chaos-laced run, seeking to ≥ 10 assorted ticks including tick 0 and the final tick.
- [ ] Seek to any tick in a 20-minute session ≤ 250 ms (snapshot interval 300 achieves this with margin).
- [ ] Branch test: seek back, inject new event, resume; future truncated; the branched timeline is itself deterministic (hash test on the branched run).
- [ ] Snapshot ring memory bounded (assert count ≤ ring size + pinned tick-0).

**Risks.** *Forgotten state in serialize* — the round-trip-then-tick test catches it; keep `World` flat and plain-data so `serialize` is near-mechanical. *Typed-array JSON cost* — `routing` (Int32Array, 250k entries) dominates snapshot size; serialize as a plain number array first. `// ponytail: JSON snapshots; base64 typed arrays when capture cost is measured, not before`.

**Order.** serialize (+test) → eventLog → snapshots → timeline.seek (+replay test) → truncate/branch (+test).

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
- [ ] Detector opens/closes incidents at expected ticks on a scripted sequence; correlated failures within the window merge into one `cascade`; after `reset()` + replay, incident list matches the live run's list.

**Risks.** *Cascade tuning* — too-sensitive thresholds melt the whole network every run, too-dull ones never cascade; make M/threshold/degrade-factor named constants and give the crafted-topology test generous margins so tuning doesn't churn tests. *Detector over-cleverness* — three blunt rules only (outage, sustained-util, drop-spike); no anomaly-detection ambitions.

**Order.** chaosEvents (+tests) → cascade rule in sim (+test) → scenarios (+determinism test) → incidents (+tests).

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
  inject(e: SimEvent): void;          // append to log + applyEvent live
  seek(t: Tick): void;
  readonly buffers: RenderBuffers;    // render layer reads this, nothing else
  frame(nowMs: number): number;       // accumulator; returns interpolation alpha
}
// engine/bridge.ts — §8.1 exactly
```

**Dependencies.** Phases 1–3; three/R3F/drei (installed in Phase 0).

**Acceptance criteria.**
- [ ] Target scale renders at 60 fps on a mid-range GPU; exactly 3 scene draw calls (verified via `renderer.info` in the dev HUD).
- [ ] Packets glide smoothly (interpolation visibly working at 0.5× speed).
- [ ] Node color reflects status, scale reflects queue load; link color ramps with utilization; injecting `node:fail` from the console produces visible reroute + congestion shift.
- [ ] Clicking a node selects it (highlight + `uiStore` updated); clicking empty space deselects.
- [ ] No React re-renders during steady-state running (verified once with React DevTools profiler).
- [ ] T9 passes.

**Risks.** *React-bypass discipline erodes* — tick state creeping into React craters fps; guarded by the no-re-renders acceptance check plus the throttled-store rule. *instanceMatrix update cost* — 10k matrix writes per frame are fine only in one loop with preallocated `Object3D`/`Matrix4` scratch objects; no per-frame allocation in `useFrame`. *Visual tuning sinkhole* — timebox the neon look: emissive materials + dark bg + additive packet blending; bloom explicitly deferred.

**Order.** bridge + test → simController (accumulator, no UI) → Scene/Nodes/Links (static world visible) → Packets + interpolation → status/utilization coloring → picking.

---

### 12.5 Phase 5 — UI & State

**Goal.** Control the thing: play/pause/speed, timeline scrubbing, chaos buttons, inspector, incident feed.

**Files to create.** `src/state/simStore.ts`, `uiStore.ts`, `src/ui/ControlBar.tsx`, `TimelineScrubber.tsx`, `Inspector.tsx`, `IncidentFeed.tsx`; wire panels into `App.tsx`.

**Public APIs.** §9.1 store shapes exactly. UI components take no props — they read stores. `simStore` actions delegate to the `SimController` instance.

**Dependencies.** Phases 1–4.

**Acceptance criteria.**
- [ ] Play/pause/speed (0.5–4×)/single-step all work; tick counter advances (throttled, no jitter jank).
- [ ] Scrubber: drag anywhere in history → world visibly restores ≤ 250 ms; release → resume from there; scrubbing during live run pauses first.
- [ ] Editing the past (seek back + inject chaos via button) truncates and rebuilds the timeline; scrubber extent updates.
- [ ] Chaos buttons: fail-selected-node, degrade-selected-link, region outage at selection, traffic burst; scenario dropdown loads and schedules a scenario's events.
- [ ] Inspector shows live-updating (4 Hz) detail for selected node (status, queue depth, throughput) or link (utilization, capacity, latency).
- [ ] Incident feed lists incidents live; clicking one seeks to its `startTick`.
- [ ] Plain CSS; no component library added.

**Risks.** *Scrub-seek flooding* — throttle seeks to 10 Hz and coalesce to the latest target; seeking is synchronous main-thread work until Phase 6. *Store/controller circular imports* — the controller is created once and handed to stores via a one-time `init(controller)` action (or an `engine/instance.ts` module); pick one and keep stores free of engine imports at module top level.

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
- [ ] If worker built: sim tick off main thread; scrub during heavy sim stays responsive; the full determinism + replay suite passes identically through the worker protocol (same hashes as direct mode).
- [ ] If routing staging built: a topology event causes no frame > 20 ms.
- [ ] Dev HUD shows tick p95, fillBuffers time, draw calls, fps.

**Risks.** *Building it unnecessarily* — the biggest risk is doing this phase without measurements demanding it; Phase 1's ≤ 4 ms tick at target scale likely means the worker never earns its complexity. *Worker × Time Machine* — seeks must serialize through the message queue (coalesce in the worker, respond with `seeked`); the log and snapshots live inside the worker so there is one owner. *Transferable churn* — neutered-buffer bugs; the ping-pong ownership rule plus an assert on buffer byteLength catch them.

**Order.** measure (HUD first) → routing staging if gated → worker if gated → re-run full test suite through the worker protocol.

---

## 13. Cross-Phase Invariants

Every phase MUST preserve all five:

1. `sim/` imports nothing outside `sim/`. Lint-enforced (§2.3).
2. Same seed + same event log ⇒ same hashes. CI-enforced — T1 and T2 are the merge gate.
3. Per-frame data never passes through React or Zustand.
4. All external influence on the sim flows through `SimEvent` + `EventLog` — no side doors, or the Time Machine silently lies.
5. Constants that tune feel (capacities, thresholds, EMA alphas, snapshot interval) live in named-constant blocks, not inline literals — the physical feel of the sim will need tuning that code structure must not resist.

---

*End of specification.*
