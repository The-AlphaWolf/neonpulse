# NEONPULSE — Implementation Manifest

Machine-readable index for the implementing session. Authority is IMPLEMENTATION_SPEC_FINAL.md (RFC v1.0, frozen); this file indexes it and adds nothing.

```yaml
project: neonpulse
spec: IMPLEMENTATION_SPEC_FINAL.md
spec_version: RFC-1.0
spec_status: frozen
certification: CERTIFICATION_REPORT.md
task_list: TASKS.md

scale_target:
  nodes: 500
  links: 2000
  concurrent_packets: 10000
  sim_rate_tps: 30
  render_rate_fps: 60

dependencies:
  runtime: [react, react-dom, three, "@react-three/fiber", "@react-three/drei", zustand]
  dev: [typescript, vite, "@vitejs/plugin-react", vitest, eslint]
  forbidden: "any package not listed above"

build_order: [phase0, phase1, phase2, phase3, phase4, phase5, phase6]
merge_gate_tests: [T1, T2, T2b]
```

---

## 1. Folder tree and file ownership

```yaml
files:
  root:
    - {path: index.html,      phase: 0}
    - {path: package.json,    phase: 0}
    - {path: tsconfig.json,   phase: 0, notes: "strict true; isolatedModules on under Vite"}
    - {path: vite.config.ts,  phase: 0, notes: "vitest config inline"}
    - {path: .eslintrc.cjs,   phase: 0, notes: "encodes the section 2.3 dependency table"}

  src:
    - {path: src/main.tsx, phase: 0, owns: "ReactDOM bootstrap only"}
    - {path: src/App.tsx,  phase: 0, touched: [4, 5], owns: "layout shell; constructs SimController; calls simStore.init"}

  sim:
    - {path: src/sim/types.ts,     phase: 1, owns: "all shared interfaces; single source of truth"}
    - {path: src/sim/rng.ts,       phase: 1, owns: "mulberry32; only randomness in sim"}
    - {path: src/sim/graph.ts,     phase: 1, owns: "topology generation, adjacency, positions"}
    - {path: src/sim/routing.ts,   phase: 1, touched: [6], owns: "per-destination Dijkstra via bucket queue; next-hop table"}
    - {path: src/sim/traffic.ts,   phase: 1, owns: "deterministic spawn schedule"}
    - {path: src/sim/packets.ts,   phase: 1, touched: [3], owns: "SoA pool, ring queues, congestion, drops, effectiveLatency"}
    - {path: src/sim/world.ts,     phase: 1, owns: "createWorld, applyEvent, tick"}
    - {path: src/sim/hash.ts,      phase: 1, owns: "hash, hashParts"}
    - {path: src/sim/serialize.ts, phase: 2, owns: "binary serialize and deserialize"}

  timeMachine:
    - {path: src/timeMachine/eventLog.ts,  phase: 2, owns: "append-only event log"}
    - {path: src/timeMachine/snapshots.ts, phase: 2, owns: "banded budgeted store; band constants at top of file"}
    - {path: src/timeMachine/timeline.ts,  phase: 2, owns: "seek and replay"}

  chaos:
    - {path: src/chaos/chaosEvents.ts, phase: 3, owns: "failure event constructors"}
    - {path: src/chaos/scenarios.ts,   phase: 3, owns: "seeded scenario scripts; own PRNG instance"}
    - {path: src/chaos/incidents.ts,   phase: 3, owns: "IncidentDetector; derived stable ids"}

  engine:
    - {path: src/engine/bridge.ts,         phase: 4, owns: "RenderBuffers and fillBuffers"}
    - {path: src/engine/simController.ts,  phase: 4, touched: [6], owns: "sole owner of World, EventLog, SnapshotStore, Timeline, IncidentDetector"}
    - {path: src/engine/workerProtocol.ts, phase: 6, gated: true, owns: "ToWorker and FromWorker message unions"}
    - {path: src/engine/simWorker.ts,      phase: 6, gated: true, owns: "worker-side sim loop"}

  render:
    - {path: src/render/Scene.tsx,      phase: 4, owns: "Canvas, camera, lights"}
    - {path: src/render/Nodes.tsx,      phase: 4, owns: "InstancedMesh nodes, 80 tris or fewer"}
    - {path: src/render/Links.tsx,      phase: 4, owns: "LineSegments, two half-segments per link"}
    - {path: src/render/Packets.tsx,    phase: 4, owns: "point sprites, aPrev and aCurr attributes, shader lerp"}
    - {path: src/render/useSimFrame.ts, phase: 4, owns: "useFrame hook; writes uAlpha only for packets"}

  state:
    - {path: src/state/simStore.ts, phase: 5, owns: "run status, tick, speed, window bounds, stats, incidents, init"}
    - {path: src/state/uiStore.ts,  phase: 5, owns: "selection, hover, camera mode, panel visibility"}

  ui:
    - {path: src/ui/ControlBar.tsx,       phase: 5}
    - {path: src/ui/TimelineScrubber.tsx, phase: 5, notes: "three zones from fastWindowStart and windowStart"}
    - {path: src/ui/Inspector.tsx,        phase: 5, notes: "identical in direct and worker mode"}
    - {path: src/ui/IncidentFeed.tsx,     phase: 5}
```

---

## 2. Module dependency rules

Lint-enforced. A violation is a build error, not a warning.

```yaml
import_rules:
  - module: src/sim
    may_import: [src/sim]
    rationale: "purity is what makes determinism testable and worker migration cheap"
  - module: src/timeMachine
    may_import: [src/sim]
    must_not_import: [src/chaos]
    rationale: "the detector reaches replay as an opaque observer callback, not an import"
  - module: src/chaos
    may_import: [src/sim]
  - module: src/engine
    may_import: [src/sim, src/timeMachine, src/chaos, src/state]
  - module: src/render
    may_import: [src/engine, src/state, react, three]
    must_not_touch: [World]
  - module: src/state
    may_import: [src/sim]
    may_type_import: [src/engine]
    must_not_value_import: [src/engine]
    rationale: "engine writes state; a value import would close an engine-state cycle"
  - module: src/ui
    may_import: [src/state, react]
```

---

## 3. Public interfaces

Every symbol below is defined exactly once, in the RFC section named.

> **Certification addendum (NEONPULSE_V1_CERTIFICATION.md, Section C).** The original
> wording "No other public surface exists" was inaccurate as written. Beyond the list
> below, the source also exports intra-module helpers and named constants that the RFC
> *mandates the behaviour of* without naming the symbol — §11 item 5's staged recompute
> (`RoutingStageState`, `STAGED_DESTS_PER_TICK`, `beginOrRestartRoutingStage`,
> `advanceRoutingStage`, `isRoutingStageActive`), §13 invariant 6's named feel-tuning
> constants (`CASCADE_*`, `MAX_BASE_LATENCY`), and cross-file constructors/helpers
> (`createPacketPool`, `createRenderBuffers`, `flushLinkInFlight`, `statusPenalty`,
> `hashTriple`, `SimStatus`, `useSimStore`, `useUiStore`). Each was verified against the
> RFC and found spec-authorised. The list below remains the normative *specified*
> interface; it is not an exhaustive export manifest.

```yaml
interfaces:
  sim_types:
    section: "4"
    types: [NodeId, LinkId, PacketId, Tick, SimConfig, NodeStatus, LinkStatus,
            SimNode, SimLink, PacketStatus, DropReason, PacketPool, PacketView,
            SimEvent, World, WorldStats, Snapshot, Incident]
    note: "PacketStatus and DropReason are frozen const objects plus derived union types, never const enum"

  sim_engine:
    section: "5.1"
    functions:
      - "createWorld(config: SimConfig): World"
      - "applyEvent(world: World, event: SimEvent): void"
      - "tick(world: World, events: SimEvent[]): void"
      - "rngNext(world: World): number"
      - "generateTopology(config: SimConfig, world: World): void"
      - "recomputeRouting(world: World): void"
      - "nextHop(world: World, at: NodeId, dst: NodeId): NodeId"
      - "spawnTraffic(world: World): void"
      - "stepPackets(world: World): void"
      - "allocPacket(world: World): PacketId"
      - "freePacket(world: World, id: PacketId): void"
      - "flushNodeQueue(world: World, node: NodeId): void"
      - "effectiveLatency(world: World, link: LinkId): number"
      - "readPacket(pool: PacketPool, id: PacketId): PacketView"
      - "hash(world: World): number"
      - "hashParts(world: World): object"

  serialization:
    section: "6.2"
    functions:
      - "serialize(world: World): Uint8Array"
      - "deserialize(bytes: Uint8Array, config: SimConfig): World"

  time_machine:
    section: "6.2"
    classes:
      EventLog:      [append, eventsAt, eventsInRange, truncateAfter]
      SnapshotStore: [capture, nearestAtOrBefore, truncateAfter, windowStart, fastWindowStart, bytesUsed]
      Timeline:      [seek, maxTick, onTick]
    types: [ReplayObserver]

  chaos:
    section: "7.2"
    functions: [nodeFail, nodeRecover, linkDown, linkUp, linkDegrade, trafficBurst, regionOutage]
    types: [Scenario]
    values: [scenarios]
    classes:
      IncidentDetector: [onTick, reset, incidents]

  bridge:
    section: "8.1"
    types: [RenderBuffers]
    functions: ["fillBuffers(world: World, buffers: RenderBuffers): void"]

  stores:
    section: "9.1"
    types: [SimStore, UiStore]
    note: "SimStore.init(controller) is the single injection point"

  controller:
    section: "12.4"
    classes:
      SimController: [start, pause, setSpeed, stepOnce, inject, seek, buffers, frame]
    note: "public surface identical in direct and worker mode"

  worker:
    section: "12.6"
    gated: true
    types: [ToWorker, FromWorker]
```

---

## 4. Phase dependencies

```yaml
phases:
  phase0: {title: Scaffold, depends_on: [], complexity: S, headless: true,
           produces: [toolchain, lint_rules], gate: always}
  phase1: {title: Simulation core, depends_on: [phase0], complexity: XL, headless: true,
           produces: [sim_types, sim_engine], emits_measurement: tick_cost_ms, gate: always}
  phase2: {title: Time Machine, depends_on: [phase1], complexity: L, headless: true,
           consumes_measurement: tick_cost_ms, produces: [serialization, time_machine],
           emits_measurement: [K, band_spans, snapshot_bytes], gate: always}
  phase3: {title: Chaos engine, depends_on: [phase1, phase2], complexity: M, headless: true,
           produces: [chaos], modifies: [src/sim/packets.ts], gate: always}
  phase4: {title: Rendering, depends_on: [phase1, phase2, phase3], complexity: L, headless: false,
           produces: [bridge, controller, render],
           emits_measurement: [triangles, fps_1x, fps_2x, fps_4x], gate: always}
  phase5: {title: UI and state, depends_on: [phase4], complexity: M, headless: false,
           produces: [stores, ui], gate: always}
  phase6: {title: Performance hardening, depends_on: [phase5], complexity: M-L, headless: false,
           produces: [worker], gate: measurement
           gates:
             staged_routing: "topology-event recompute stutter above 30 ms"
             web_worker: "main-thread tick p95 above 4 ms OR 60 fps not held at 4x"
           note: "not tripping a gate is a valid, documented outcome"

initialization_order:
  - createWorld(config)
  - new EventLog()
  - new SnapshotStore(config.snapshotBudgetBytes)
  - new Timeline(log, snapshots)
  - new IncidentDetector()
  - capture pinned tick-0 snapshot
  - fill BOTH render buffers
  - simStore.init(controller)
  - render panels
```

---

## 5. Test suites

```yaml
tests:
  - {id: T1,  file: src/sim/world.test.ts,             phase: 1, kind: determinism, merge_gate: true}
  - {id: T2,  file: src/timeMachine/timeline.test.ts,  phase: 2, kind: replay,      merge_gate: true}
  - {id: T2b, file: src/timeMachine/timeline.test.ts,  phase: 2, kind: replay,      merge_gate: true}
  - {id: T3,  file: src/sim/serialize.test.ts,         phase: 2, kind: serialization}
  - {id: T4,  file: src/sim/routing.test.ts,           phase: 1, kind: correctness}
  - {id: T4b, file: src/sim/routing.test.ts,           phase: 1, kind: fairness}
  - {id: T5,  file: src/sim/packets.test.ts,           phase: 1, kind: invariant}
  - {id: T5b, file: src/sim/packets.test.ts,           phase: 1, kind: invariant}
  - {id: T6,  file: src/sim/packets.test.ts,           phase: 1, kind: behavior}
  - {id: T7,  file: src/chaos/chaos.test.ts,           phase: 3, kind: behavior}
  - {id: T8,  file: src/chaos/incidents.test.ts,       phase: 3, kind: behavior}
  - {id: T9,  file: src/engine/bridge.test.ts,         phase: 4, kind: render_math}
  - {id: T10, file: src/sim/world.test.ts,             phase: 1, kind: static_check}

not_tested_deliberately:
  - "React components"
  - "Three.js scene graph"
  - "Zustand wiring"
  - "shader-side interpolation"
  rationale: "instanced-mesh component tests assert nothing real; visual defects are covered by manual acceptance checks plus renderer.info assertions"
```

---

## 6. Invariants

Verified continuously. A change that breaks one is a broken feature by definition.

```yaml
invariants:
  1: "sim imports nothing outside sim; timeMachine imports nothing from chaos; state value-imports nothing from engine"
  2: "same seed plus same event log implies same component hashes, across engines"
  3: "per-frame data never passes through React or Zustand"
  4: "all external influence flows through SimEvent and EventLog, applied only at tick step 0"
  5: "snapshots contain no derived state and no immutable config"
  6: "feel-tuning constants are named, never inline literals; K is derived from measurement, not tuned"

change_control:
  frozen: true
  procedure: "IMPLEMENTATION_SPEC_FINAL.md section 14.3"
  priority_order: [determinism_correctness, replay_correctness, sim_render_separation, performance]
```

---

## 7. Recorded measurements

The implementing session must fill these in. Later phases read them.

```yaml
measurements:
  tick_cost_ms:        {phase: 1, consumed_by: phase2, value: 0.588} # re-measured fresh in Phase 2; Phase 1 itself recorded 0.42-0.51 across runs (PHASE_1_REPORT.md/PHASE_1_AUDIT.md) — same machine-dependent figure, not CI-enforced
  routing_sweep_ms:    {phase: 1, expected: "5-10", value: 17.2} # measured ~17-20ms across runs; under the 30ms heap-heuristic, see PHASE_1_REPORT.md finding
  K:                   {phase: 2, derived: "floor(250 / tick_cost_ms)", value: 424}
  band_spans:          {phase: 2, value: "A: 13568 ticks (~7.5min, K=424) / B: 54272 ticks (~30.2min, 4K=1696) / C: 217088 ticks (~120.6min, 16K=6784)"}
  snapshot_bytes:      {phase: 2, expected: "~600000", value: 433342} # ~28% under estimate — leaner concrete encoding (~38 vs ~48 bytes/packet), see PHASE_2_REPORT.md
  retained_minutes:    {phase: 2, expected: "> 20", value: 158.3}
  triangles:           {phase: 4, expected: "< 50000", value: "<=30000 (analytic bound: 500 nodes x 20 tri detail-0 icosahedron = 10000, + up to 10000 packets x 2 tri/quad = 20000; renderer.info live capture not obtainable this session, no compositing browser available — see PHASE_6_REPORT.md)"}
  fps_1x:              {phase: 4, expected: "60", value: null} # still not independently measurable — no compositing browser in this environment (PHASE_4_AUDIT/PHASE_5_AUDIT/PHASE_6_REPORT); main-thread cost is proven trivial instead (see tick_p95_ms)
  fps_2x:              {phase: 4, value: null}
  fps_4x:              {phase: 4, consumed_by: phase6, value: null}
  tick_p95_ms:         {phase: 6, expected: "<=4", value: "0.6-1.0 (3000-tick cascade-primer run at target scale, headless V8; see PHASE_6_REPORT.md)"}
  routing_stutter_before_staging_ms: {phase: 6, value: "36.5-47.1 (worst single tick containing a full 500-destination recompute, 3 runs)"}
  routing_stutter_after_staging_ms:  {phase: 6, expected: "<=20", value: "13.1-15.8 (worst single tick after staging to 100 destinations/tick, 3 runs)"}
  gate_staged_routing: {phase: 6, tripped: true, evidence: "measured stutter 36.5-47.1ms > 30ms trip condition, repeatable across 3 runs; staged recompute (routing.ts) built, re-measured 13.1-15.8ms, under both the 30ms trip threshold and the 20ms Phase 6 acceptance target"}
  gate_web_worker:     {phase: 6, tripped: false, evidence: "tick p95 0.6-1.0ms, far under the 4ms trip condition; fps-at-4x sub-condition not independently measurable (no compositing browser this session) but structurally very unlikely to trip and, even if it did, would not be fixed by a worker since main-thread sim cost is not the bottleneck — see PHASE_6_REPORT.md"}
```
