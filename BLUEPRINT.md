# NEONPULSE — Technical Blueprint

Architecture and phased implementation guide. No production code here — this document is the contract an implementing engineer (Claude Sonnet 5) builds against, one phase at a time.

**What NEONPULSE is:** a deterministic, replayable 3D simulation of a packet-switched network — nodes route packets over links, congestion builds, failures cascade — rendered live in React Three Fiber, with a Time Machine to scrub history and a Chaos Engine to inject failures.

**Scale target (drives every perf decision):** 500 nodes, 2,000 links, 10,000 concurrent packets, 30 simulation ticks/sec, 60 fps render. Design for this; do not design past it.

---

## 1. System Architecture

### 1.1 Guiding decisions

| Decision | Reasoning | Tradeoff accepted |
|---|---|---|
| **Simulation is pure TypeScript, zero imports from React/Three** | Testable in Node, portable to a Web Worker later without rewrite, deterministic replay is only possible if sim has no rendering entanglement | A bridge layer must copy sim state into render-facing buffers each frame |
| **Deterministic fixed-tick simulation (integer ticks, seeded PRNG)** | Time Machine becomes trivial: replay = re-run. No need to log derived state, only external inputs | Sim can never read `Date.now()`, `Math.random()`, or float wall-clock time; all speed control lives outside the tick function |
| **Event sourcing for external inputs only** | The event log + seed fully determines history. Snapshots are an optimization, not a source of truth | Seeking costs up to K ticks of re-simulation (K = snapshot interval) |
| **Mutable world state, explicit serialization for snapshots** | Immutable state at 10k packets/tick is GC pressure for no benefit; determinism comes from the tick function, not immutability | Snapshot must deep-serialize; a `hash()` function guards against accidental nondeterminism |
| **Per-frame render data bypasses React entirely** | React reconciliation at 60 fps over 10k packets is a non-starter. `useFrame` writes instanced buffers directly | Two state worlds: React/Zustand for UI-rate state, typed arrays for frame-rate state. The boundary must stay disciplined |
| **Chaos Engine is an event vocabulary, not a subsystem** | Chaos injections are just external events into the same log as user actions. One pipeline, free replay of chaos scenarios | Cascade logic lives inside sim rules, not in the chaos module — the chaos module only *emits* |
| **Web Worker deferred to the final phase, behind a measured gate** | Worker boundary complicates debugging and Time Machine development. The sim is already worker-shaped (pure, message-driven) so the move is cheap *when needed* | Main thread carries sim cost until measurement proves it must move |

### 1.2 High-level diagram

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

**Dependency rule (enforce with ESLint `no-restricted-imports`):** `sim/` imports nothing from `engine/`, `render/`, `state/`, `ui/`, `react`, or `three`. `timeMachine/` and `chaos/` import only from `sim/`. Violations break determinism guarantees — treat as build errors.

---

## 2. Folder / Project Structure

```
neonpulse/
├── BLUEPRINT.md                  # this document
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
    │   ├── types.ts              # all shared interfaces (§3) — single source of truth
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
    │   └── timeline.ts           # seek(tick), replay ranges; owns log + snapshots together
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

**What is deliberately absent:** no `utils/`, no `constants/`, no `hooks/` grab-bag directories, no config system beyond `SimConfig`, no plugin architecture, no topology editor (v1 topologies are generated, not edited — add editing only if requested later).

---

## 3. Data Models

All interfaces live in `src/sim/types.ts`. Everything is plain data — JSON-serializable, no methods, no classes — so snapshots are `structuredClone`-cheap and worker-transferable later.

```ts
// ── Identity ──────────────────────────────────────────────
export type NodeId = number;          // dense indices 0..N-1: enables array-backed
export type LinkId = number;          // storage and SoA buffers. NOT strings/uuids.
export type PacketId = number;
export type Tick = number;            // integer simulation time

// ── Configuration (immutable after createWorld) ───────────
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

// ── Topology ──────────────────────────────────────────────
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

// ── Packets (pooled — see §10) ────────────────────────────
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

// ── External events (the ONLY inputs; event-sourced) ──────
export type SimEvent =
  | { tick: Tick; type: 'node:fail';     nodeId: NodeId }
  | { tick: Tick; type: 'node:recover';  nodeId: NodeId }
  | { tick: Tick; type: 'link:down';     linkId: LinkId }
  | { tick: Tick; type: 'link:up';       linkId: LinkId }
  | { tick: Tick; type: 'link:degrade';  linkId: LinkId; factor: number }  // capacity × factor
  | { tick: Tick; type: 'traffic:burst'; srcRegion: NodeId; multiplier: number; duration: Tick };

// ── World (the entire simulation state) ───────────────────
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

// ── Time Machine ──────────────────────────────────────────
export interface Snapshot {
  tick: Tick;
  state: string;                      // JSON via serialize.ts (typed arrays encoded as number[])
  hash: number;                       // hash(world) at capture time — replay verification
}

// ── Incidents (derived, NOT part of World; UI-facing) ─────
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

**Decisions & tradeoffs:**
- **Dense numeric IDs, not UUIDs.** Arrays instead of Maps everywhere; `routing` becomes one flat `Int32Array`. Tradeoff: v1 cannot delete nodes (only fail them). Acceptable — topology mutation is out of scope.
- **`rngState` inside `World`.** A snapshot must capture PRNG state or replay diverges. This is the classic determinism bug; putting it in the state makes it impossible to forget.
- **`Incident` outside `World`.** Incidents are *derived* observations. Keeping them out of world state keeps snapshots smaller and replay simpler — the detector re-derives them during replay for free.
- **`linkProgress` as 0..1 float advanced by deterministic per-tick increments** (`1 / effectiveLatency`). Floats are deterministic when the operation sequence is identical, which fixed-tick guarantees.

---

## 4. Simulation Engine Design

### 4.1 Public API (`sim/world.ts`)

```ts
function createWorld(config: SimConfig): World;
function applyEvent(world: World, event: SimEvent): void;   // mutates; topology events set routingDirty
function tick(world: World): void;                          // mutates; advances exactly one tick
```

Plus per-module APIs:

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

### 4.2 Tick loop (fixed order — order IS the determinism contract)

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
  7. update world.stats
```

**Decisions & tradeoffs:**
- **Iteration in ascending id order, always.** Any unordered iteration (object key order, Map insertion order after mutation) is a nondeterminism landmine. Arrays + ascending index kill the whole bug class.
- **Congestion = admission control + finite queues, not flow equations.** Queue-full drops and admission backpressure produce visually convincing congestion collapse (queues grow → latency grows → TTL drops spike) with ~40 lines of logic. Fluid-flow or TCP window modeling adds nothing visible at this abstraction level. `// ponytail: admission-control congestion; swap in per-flow fairness only if a feature needs it`.
- **Routing recompute only on topology events** (`routingDirty`), not per tick. Dijkstra × 500 sources on a 2k-edge graph is ~10–30 ms — fine occasionally, fatal per-tick. Tradeoff: routing ignores live congestion (packets don't route *around* congestion). This is the correct v1 tradeoff — congestion-aware re-routing every T ticks can be added later as a periodic `routingDirty = true`, one line.
- **Speed control lives in the controller, not the sim.** `tick()` knows nothing about wall time. 2× speed = call `tick()` twice per accumulator window. Pause = stop calling. Sim purity preserved.

---

## 5. Time Machine Design

### 5.1 Model

Deterministic sim + seed + external event log ⇒ any past state is recomputable. Snapshots exist only to bound recompute cost.

```
history(t) = replay from snapshot floor(t) applying logged events, ticking to t
```

### 5.2 Public API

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

### 5.3 Seek algorithm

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

Worst-case seek cost = K ticks of simulation (K=300 ≈ 10 s of sim time, well under one second of wall time at expected tick cost). Scrubbing UI throttles seeks to ~10 Hz.

### 5.4 Branching (edit-the-past)

Seeking backward then injecting a new event **truncates the future**: `log.truncateAfter(t)`, `snapshots.truncateAfter(t)`, resume live from `t`. Single linear timeline.

**Decisions & tradeoffs:**
- **Re-simulation over state diffs / reverse ticks.** Reverse simulation is a research project; diff logs double memory and create a second source of truth that drifts. Re-sim is ~50 lines and *provably* correct because determinism is independently tested. Tradeoff: seek latency bounded by K — tune `snapshotInterval` if scrubbing feels sticky.
- **Ring buffer of snapshots, unbounded event log.** Events are tiny (~40 bytes); snapshots are ~1–2 MB serialized at target scale. Keep the last ~40 snapshots (≈ 20 min of history) plus the tick-0 snapshot pinned; seeks earlier than the ring replay from tick 0. Events kept forever within a session.
- **No branching tree of timelines.** Single timeline with truncate-on-edit. A branch tree is a whole product feature nobody asked for.

---

## 6. Chaos Engine Design

### 6.1 Architecture

Chaos is **three thin pieces over the existing event pipeline** — not an engine:

1. **Vocabulary** (`chaosEvents.ts`) — typed constructors: `nodeFail(tick, id)`, `linkDown(tick, id)`, `linkDegrade(tick, id, factor)`, `trafficBurst(...)`, `regionOutage(world, tick, centerNode, radius)` (expands to a list of node/link events). Everything returns `SimEvent[]` appended to the same `EventLog` as user actions — **chaos is replayable for free**.
2. **Scenarios** (`scenarios.ts`) — seeded scripts that pre-generate event schedules: `randomChaos(seed, rate)`, `cascadePrimer(seed)`, `rushHour(seed)`. A scenario is `(config) => SimEvent[]`. Own PRNG instance (not the world's — scenario generation must not perturb sim randomness).
3. **Incident detector** (`incidents.ts`) — read-only observer, called by the controller after each tick. Watches transitions (node up→down, sustained utilization > 0.9, drop-rate spikes) and opens/closes `Incident` records. Groups correlated failures within a time window into a single `cascade` incident.

### 6.2 Propagation rules — live in `sim/`, not `chaos/`

Cascading behavior is simulation physics, so it belongs in the tick:

- Node fails → its links stop admitting (checked in step 5b) → `routingDirty` → reroute → surviving paths absorb load → utilization climbs → queues fill → drops spike.
- **Overload cascade rule** (in `tick` step 6): a link with `utilization > 0.95` sustained for `M` ticks flips itself to `degraded` (capacity halved), which can snowball — this makes cascade failures *emergent* rather than scripted, and deterministic, so replays reproduce the cascade exactly.

**Decisions & tradeoffs:**
- **Emergent cascades over scripted ones.** The chaos module injects only *primary* failures; the sim produces secondary effects. This is more honest, less code, and Time-Machine-consistent. Tradeoff: cascade tuning is indirect (thresholds `M`, 0.95, degrade factor live in `SimConfig`-adjacent constants) — expose them as named constants in `packets.ts` for tuning.
- **Detector is derived and stateless-per-replay.** During a seek/replay the controller re-runs the detector, so the incident feed always matches the visible timeline position.

---

## 7. Rendering Architecture

### 7.1 The bridge (`engine/bridge.ts`) — the sim/render boundary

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

`fillBuffers` computes each packet's world-space xyz from `(link endpoints, fromNode, linkProgress)`. Renderer never touches `World`. This exact buffer set becomes the transferable worker message in Phase 6 — the boundary is designed once and reused.

### 7.2 Render loop

- `SimController` runs a `requestAnimationFrame` accumulator: `while (acc >= tickMs) { tick(); acc -= tickMs }`, then `alpha = acc / tickMs`.
- `useSimFrame` (inside R3F `useFrame`): for each active packet, `pos = lerp(prevBuf, currBuf, alpha)` → write `InstancedMesh.instanceMatrix`. Nodes: write per-instance color (status) and scale (load). Links: write vertex colors from `linkUtil`. Set `needsUpdate` flags; nothing else re-renders.
- **React renders structure once.** Three components (`Nodes`, `Links`, `Packets`) mount one instanced object each and never re-render on sim data. Only UI panels re-render, driven by throttled Zustand updates.

### 7.3 Interaction

- Node picking: raycast against the nodes `InstancedMesh` (`instanceId` → `NodeId`) → `uiStore.select(...)`. Packet picking: skip in v1 — 10k moving instances raycast poorly and the Inspector can list packets at a selected node instead.
- Selection highlight: per-instance color write, not extra meshes.

**Decisions & tradeoffs:**
- **Instancing for everything.** 3 draw calls for the whole scene (nodes, links, packets) vs thousands. Non-negotiable at target scale.
- **Interpolation between ticks** decouples 30 tps sim from 60 fps render — packets glide instead of stepping. Cost: one extra buffer copy per tick (double buffer swap is pointer swap; only the write is real work).
- **No post-processing in v1.** Bloom/glow sells "neon" but drei's `Bloom` can be added in one component later; it changes zero architecture. Emissive materials + dark background get 80% of the look free.

---

## 8. State Management (Zustand)

Two stores. The `World` object is **not** in any store — it is owned by `SimController` (module singleton); stores hold only UI-rate projections.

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

**Ownership rules:**
- `SimController` writes `simStore` (status/tick/stats/incidents). UI only calls its actions.
- Render layer writes `uiStore` (picking) and reads it (highlight). Never writes `simStore`.
- Per-frame data (positions, colors) never passes through Zustand — bridge buffers only.

**Decisions & tradeoffs:** two stores instead of one keeps the write-frequency contract visible (simStore = controller-driven & throttled, uiStore = interaction-driven & instant). More than two is ceremony. Vanilla Zustand, no middleware — devtools middleware is opt-in-later and persist is unwanted (a session *is* the artifact; Time Machine covers history).

---

## 9. Testing Strategy

Vitest, colocated `*.test.ts`. The sim being pure TS means every core test runs headless in Node with zero mocks.

| Layer | Test | What it proves |
|---|---|---|
| **Determinism (the keystone)** | Two worlds, same config/seed, tick both 2,000× injecting the same events; assert `hash(a) === hash(b)` at every 100th tick | The entire Time Machine contract |
| **Replay equivalence** | Run live 1,500 ticks with a chaos scenario, recording hashes; `seek()` to assorted ticks; assert restored hash === recorded hash | Snapshot + event log + re-sim correctness end-to-end |
| **Serialization** | `deserialize(serialize(w))` then hash-equal; and ticks-after-roundtrip equal ticks-without | Snapshots capture *all* state (catches forgotten `rngState`-class bugs) |
| **Routing** | Hand-built 6-node graphs: shortest path known by inspection; fail a link, assert reroute; partition graph, assert `-1` (no route) | Dijkstra + rebuild-on-dirty |
| **Packet conservation invariant** | After any N ticks: `spawned === delivered + dropped + inFlight + queued` (checked inside a test helper, and as a dev-mode assert in `tick`) | No packet leaks in pool/queue logic |
| **Congestion** | 2-node, capacity-1 link, spawn 10 packets/tick: assert queue growth then queue-full drops; assert delivery latency rises | Admission + queue model behaves |
| **Chaos** | `regionOutage` expands to expected event list; overload cascade: saturate a link M ticks, assert self-degrade fires exactly at M | Vocabulary + emergent cascade rule |
| **Incident detector** | Scripted event sequence → expected incident open/close ticks; correlated failures within window → single `cascade` | Detector logic |
| **Render (thin)** | `fillBuffers` on a known 2-node world: assert packet xyz interpolates between node positions | The one piece of render math that can silently rot |

**Not tested:** React components, Three scene, Zustand wiring — visual/manual verification during development. Component tests for an instanced-mesh scene assert nothing real. `// ponytail: no component tests; add Playwright smoke test only if regressions actually recur`.

**CI gate:** determinism + replay tests are the merge gate. A change that breaks hash-equality is a broken feature by definition, even if it "looks fine".

---

## 10. Performance Strategy

Ordered by leverage; items 1–4 are built-in from the start (they're structural), 5–7 are gated on measurement.

1. **Instancing (Phase 4, structural):** 3 draw calls total. See §7.
2. **Object pooling (Phase 1, structural):** `packets` is a fixed array of `maxPackets` reused slots + free list. Zero allocation in steady-state ticking → no GC hitches. Pool exhaustion = spawn refusal + counter (visible as a stat, not a crash).
3. **SoA bridge buffers (Phase 4, structural):** preallocated `Float32Array`s, rewritten in place. Also the future worker-transfer format.
4. **Update scheduling (Phase 4/5):** fixed-tick accumulator with a spiral-of-death guard (cap ticks-per-frame at 4, drop remainder); Zustand throttle at 4 Hz; scrubber seek throttle at 10 Hz.
5. **Routing cost (measured gate):** if topology-event recompute stutters (> ~30 ms), stage Dijkstra sources across ticks (compute 100 sources/tick into a shadow table, swap when complete — routing is briefly stale, visually irrelevant). *Do not build until the stutter is observed.*
6. **Web Worker (Phase 6, measured gate):** move when main-thread tick p95 > 4 ms at target scale. The sim is already pure and message-shaped; the move is: controller becomes a message proxy, `RenderBuffers` become transferables (double-buffer ping-pong to avoid copies), events/seeks become messages. Seeks stay in the worker. *Everything before Phase 6 must work without the worker* — debugging through a worker boundary is misery you should not pay for during development.
7. **Frame budget** (target, 60 fps): sim tick ≤ 4 ms · fillBuffers ≤ 1 ms · useFrame writes ≤ 2 ms · three.js render ≤ 6 ms. A dev-only HUD (drei `<Stats>` + tick-time readout in `simStore.stats`) makes regressions visible from Phase 4 onward.

---

# Implementation Guide — Phases

Each phase is independently implementable from this document. Do them in order; each phase's acceptance criteria are the next phase's foundation.

---

## Phase 0 — Scaffold

**Goal:** Runnable empty app + test runner. Nothing else.

**Files:** `package.json`, `vite.config.ts` (with vitest config inline), `tsconfig.json` (`strict: true`), `.eslintrc.cjs` (dependency-boundary rule: `sim/**` may not import react/three/other layers), `index.html`, `src/main.tsx`, `src/App.tsx` (renders "NEONPULSE" on black).

**Dependencies:** `react`, `react-dom`, `three`, `@react-three/fiber`, `@react-three/drei`, `zustand`, dev: `typescript`, `vite`, `@vitejs/plugin-react`, `vitest`, `eslint`. **No others.** No state libraries beyond zustand, no lodash, no date libs, no UI kits — plain CSS for panels.

**Acceptance criteria:** `npm run dev` serves the shell; `npm test` runs an empty-suite pass; `npm run build` succeeds; lint fails on a deliberate `import three` inside `src/sim/`.

**Risks:** none real. Keep it under 30 minutes of work.

**Order:** package.json → configs → shell.

---

## Phase 1 — Simulation Core

**Goal:** Headless deterministic network sim: topology, routing, traffic, packet movement, congestion, pooling. Provable by tests alone — no rendering.

**Files:** `src/sim/types.ts`, `rng.ts`, `graph.ts`, `routing.ts`, `traffic.ts`, `packets.ts`, `world.ts`, `hash.ts` + tests: `world.test.ts` (determinism, conservation), `routing.test.ts`, `packets.test.ts` (congestion).

**Public APIs:** exactly §3 types and §4.1 signatures. `applyEvent` in this phase handles all six `SimEvent` types (they're sim semantics, even though the log arrives in Phase 2).

**Dependencies:** none (pure TS). This is the point.

**Acceptance criteria:**
- Determinism test passes: same seed ⇒ identical hashes over 2,000 ticks, including runs with mid-stream `applyEvent` calls.
- Packet conservation invariant holds under congestion and failures.
- Routing tests pass incl. reroute-after-failure and partitioned no-route.
- Congestion test shows queue growth → drops → latency rise on a saturated link.
- 2,000-tick run at target scale (500 nodes / 2k links / 10k packet pool) completes with steady-state tick time ≤ 4 ms (log it in the test output; don't hard-fail CI on machine-dependent timings).
- Zero allocations in steady-state `tick` (pool works; spot-check via a spawn/free counter test, not a heap profiler).

**Risks:** *Nondeterminism creep* — highest risk of the project; mitigate via the hash test from day one and the ascending-id iteration rule. *Congestion tuning feels wrong* — constants (queue sizes, capacities, EMA alpha) are guesses until rendering exists; put them in one named-constants block in `packets.ts` and expect to revisit in Phase 4.

**Order:** types → rng → graph → routing (+tests) → world skeleton with tick order → traffic → packets (+tests) → hash → determinism test last (it validates everything).

---

## Phase 2 — Time Machine

**Goal:** Record, seek, replay, branch-on-edit. Still headless.

**Files:** `src/timeMachine/eventLog.ts`, `snapshots.ts`, `timeline.ts`, `src/sim/serialize.ts` + tests: `serialize.test.ts`, `timeline.test.ts` (replay equivalence, branching).

**Public APIs:** §5.2 exactly, plus `serialize(world): string` / `deserialize(s): World`.

**Dependencies:** Phase 1.

**Acceptance criteria:**
- Serialization round-trip: hash-equal, and future ticks identical to a never-serialized twin.
- Replay equivalence test (§9) passes across a 1,500-tick chaos-laced run, seeking to ≥ 10 assorted ticks including tick 0 and the final tick.
- Seek to any tick in a 20-minute session completes ≤ 250 ms (snapshot interval 300 does this with margin).
- Branch test: seek back, inject new event, resume; future truncated; new timeline is itself deterministic (hash test on the branched run).
- Snapshot ring memory stays bounded (assert count ≤ ring size + pinned tick-0).

**Risks:** *Forgotten state in serialize* — the round-trip-then-tick test catches it; keep `World` flat and plain-data so `serialize` is near-mechanical. *Typed array JSON cost* — `routing` (Int32Array, 250k entries) dominates snapshot size; serialize it as a plain number array first, base64 it only if snapshot capture shows up in tick-time measurements. `// ponytail: JSON snapshots; base64 typed arrays when capture cost is measured, not before`.

**Order:** serialize (+test) → eventLog → snapshots → timeline.seek (+replay test) → truncate/branch (+test).

---

## Phase 3 — Chaos Engine

**Goal:** Failure vocabulary, seeded scenarios, emergent cascade rule, incident detection. Still headless.

**Files:** `src/chaos/chaosEvents.ts`, `scenarios.ts`, `incidents.ts`; modify `src/sim/packets.ts` (overload-cascade rule in tick step 6) + tests: `chaos.test.ts`, `incidents.test.ts`.

**Public APIs:**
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

**Dependencies:** Phases 1–2 (scenarios feed the EventLog).

**Acceptance criteria:**
- All vocabulary constructors produce events that `applyEvent` consumes with visible state effect (assert per type).
- Overload cascade: saturating one link for M ticks flips it degraded at exactly tick M; a crafted topology shows ≥ 2-deep cascade — deterministically, hash-verified across two runs.
- `cascade-primer` scenario reliably produces a cascade incident; `random-chaos` with a fixed seed produces an identical event list every run.
- Detector opens/closes incidents at expected ticks on a scripted sequence; correlated failures within the window merge into one `cascade` incident; after `reset()` + replay, incident list matches the live run's list.

**Risks:** *Cascade tuning* — too-sensitive thresholds melt the whole network every run, too-dull ones never cascade; make M/threshold/degrade-factor named constants and give the crafted-topology test generous margins so tuning doesn't churn tests. *Detector heuristics too clever* — start with three blunt rules (outage, sustained-util, drop-spike); resist ML-flavored anomaly detection nobody asked for.

**Order:** chaosEvents (+tests) → cascade rule in sim (+test) → scenarios (+determinism test) → incidents (+tests).

---

## Phase 4 — Rendering

**Goal:** The sim on screen: instanced nodes/links/packets, interpolated motion, the neon look, picking. First visible phase.

**Files:** `src/engine/simController.ts`, `bridge.ts`, `src/render/Scene.tsx`, `Nodes.tsx`, `Links.tsx`, `Packets.tsx`, `useSimFrame.ts`; wire into `App.tsx` + test: `bridge.test.ts` (fillBuffers math only).

**Public APIs:**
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
// engine/bridge.ts — §7.1 exactly
```

**Dependencies:** Phases 1–3; three/R3F/drei (already installed).

**Acceptance criteria:**
- Target scale renders at 60 fps on a mid-range GPU; exactly 3 scene draw calls (verify via `renderer.info` in the dev HUD).
- Packets glide smoothly (interpolation visibly working at 0.5× speed).
- Node color reflects status (up/degraded/down), scale reflects queue load; link color ramps with utilization; injecting `node:fail` from the console produces visible reroute + congestion shift.
- Clicking a node selects it (highlight + `uiStore` updated); clicking empty space deselects.
- No React re-renders during steady-state running (verify with React DevTools profiler once).
- `bridge.test.ts`: packet xyz interpolates correctly on a known 2-node world.

**Risks:** *The React-bypass discipline erodes* — someone (future you) puts tick state into React and fps craters; the "no re-renders" acceptance check plus the throttled-store rule guards it. *instanceMatrix update cost* — writing 10k matrices per frame is fine, but only if done in one loop with preallocated `Object3D`/`Matrix4` scratch objects; no per-frame allocation in `useFrame`. *Visual tuning sinkhole* — timebox the neon look: emissive materials + dark bg + additive packet blending; bloom postprocessing explicitly deferred.

**Order:** bridge + test → simController (accumulator, no UI) → Scene/Nodes/Links (static world visible) → Packets + interpolation → status/utilization coloring → picking.

---

## Phase 5 — UI & State

**Goal:** Control the thing: play/pause/speed, timeline scrubbing, chaos buttons, inspector, incident feed.

**Files:** `src/state/simStore.ts`, `uiStore.ts`, `src/ui/ControlBar.tsx`, `TimelineScrubber.tsx`, `Inspector.tsx`, `IncidentFeed.tsx`; wire panels into `App.tsx`.

**Public APIs:** §8 store shapes exactly. UI components take no props — they read stores. `simStore` actions delegate to the `SimController` instance.

**Dependencies:** Phases 1–4.

**Acceptance criteria:**
- Play/pause/speed (0.5–4×)/single-step all work; tick counter advances (throttled, no jitter jank).
- Scrubber: drag anywhere in history → world visibly restores ≤ 250 ms; release → resume from there; scrubbing during live run pauses first.
- Editing the past (seek back + inject chaos via button) truncates and rebuilds the timeline; scrubber extent updates.
- Chaos: buttons for fail-selected-node, degrade-selected-link, region outage at selection, traffic burst; scenario dropdown loads and schedules a scenario's events.
- Inspector shows live-updating (4 Hz) detail for selected node (status, queue depth, throughput) or link (utilization, capacity, latency).
- Incident feed lists incidents live; clicking one seeks to its `startTick`.
- Plain CSS. No component library added.

**Risks:** *Scrub-seek flooding* — throttle seeks to 10 Hz and coalesce to the latest target; seeking is synchronous main-thread work until Phase 6. *Store/controller circular imports* — controller is created in a module (`engine/instance.ts` or created in `App` and passed to store actions once via an `init(controller)` action); pick one and keep stores free of engine imports at module top-level.

**Order:** stores → ControlBar → TimelineScrubber → chaos buttons → Inspector → IncidentFeed.

---

## Phase 6 — Performance Hardening (gated: build only what measurement demands)

**Goal:** Hit frame budget at target scale under worst case (cascade + 10k packets + scrubbing). **First: measure.** Every item below has a gate; skip any item whose gate doesn't trip.

**Files (conditional):** `src/engine/simWorker.ts` + `workerProtocol.ts` (if worker gate trips); modifications to `simController.ts` (proxy mode), `routing.ts` (staged recompute, if routing gate trips).

**Public APIs (worker path):**
```ts
// workerProtocol.ts — discriminated-union messages
type ToWorker   = { t:'init'; config } | { t:'setSpeed'; x } | { t:'pause' } | { t:'play' }
                | { t:'inject'; e: SimEvent } | { t:'seek'; tick } | { t:'buffers'; buf } /* returned */;
type FromWorker = { t:'frame'; buffers: Transferable[]; tick; alpha }
                | { t:'stats'; stats; incidents } | { t:'seeked'; tick };
```
`SimController`'s public surface is **unchanged** — callers cannot tell which mode is live. Ping-pong transferable buffers (worker owns one set, main owns the other, swap on each frame message).

**Dependencies:** Phases 1–5 complete and visually correct.

**Acceptance criteria:**
- Worst-case scenario (cascade-primer at target scale) holds ≥ 55 fps.
- If worker built: sim tick off main thread; scrub during heavy sim stays responsive; determinism + replay test suite passes identically when run through the worker protocol (same hashes as direct mode).
- If routing staging built: topology event causes no frame > 20 ms.
- Dev HUD shows tick p95, fillBuffers time, draw calls, fps.

**Risks:** *Building it unnecessarily* — the biggest risk is doing this phase without the measurements saying so; Phase 1's ≤ 4 ms tick at target scale likely means the worker never earns its complexity. *Worker + Time Machine interaction* — seeks must serialize through the message queue (coalesce in the worker, respond with `seeked`); keep the log and snapshots inside the worker so there's one owner. *Transferable churn* — neutered-buffer bugs; the ping-pong ownership rule and an assert on buffer byteLength catch them.

**Order:** measure (HUD first) → routing staging if gated → worker if gated → re-run full test suite through worker protocol.

---

## Cross-phase invariants (every phase must preserve)

1. `sim/` imports nothing outside `sim/`. Lint-enforced.
2. Same seed + same event log ⇒ same hashes. CI-enforced (determinism + replay tests are the merge gate).
3. Per-frame data never passes through React or Zustand.
4. All external influence on the sim flows through `SimEvent` + `EventLog` — no side doors, or the Time Machine silently lies.
5. Constants that tune feel (capacities, thresholds, EMA alphas, snapshot interval) live in named-constant blocks, not inline literals — the physical-feel of the sim will need tuning that code structure must not resist.
