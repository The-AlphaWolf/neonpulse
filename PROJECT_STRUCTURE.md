# Project Structure

```
neonpulse/
├── index.html                  Vite entry
├── package.json                6 runtime deps, 5 dev deps
├── tsconfig.json                strict, isolatedModules, noUnusedLocals/Parameters
├── vite.config.ts               vitest config inline
├── .eslintrc.cjs                module-boundary allow-list (one TABLE, generated overrides)
│
├── src/
│   ├── main.tsx                 ReactDOM bootstrap
│   ├── App.tsx                  layout shell; constructs SimController
│   │
│   ├── sim/                     simulation core (Phase 1)
│   │   ├── types.ts             shared interfaces — single source of truth
│   │   ├── rng.ts                mulberry32
│   │   ├── graph.ts              topology generation, adjacency, positions
│   │   ├── routing.ts            Dial's bucket-queue Dijkstra, staged recompute
│   │   ├── traffic.ts            deterministic spawn schedule
│   │   ├── packets.ts            SoA pool, congestion, drops, cascade rule
│   │   ├── world.ts              createWorld, applyEvent, tick
│   │   ├── hash.ts               determinism-check hashing
│   │   └── serialize.ts          binary serialize/deserialize (Phase 2)
│   │
│   ├── timeMachine/              record, seek, replay (Phase 2)
│   │   ├── eventLog.ts           append-only event log
│   │   ├── snapshots.ts          banded budgeted snapshot store
│   │   └── timeline.ts           seek, replay, branch truncation
│   │
│   ├── chaos/                    failure vocabulary (Phase 3)
│   │   ├── chaosEvents.ts        failure event constructors
│   │   ├── scenarios.ts          seeded scenario scripts
│   │   └── incidents.ts          IncidentDetector
│   │
│   ├── engine/                   sim/render boundary (Phase 4)
│   │   ├── bridge.ts             RenderBuffers, fillBuffers
│   │   └── simController.ts      sole owner of World/EventLog/SnapshotStore/Timeline/IncidentDetector
│   │
│   ├── render/                   Three.js layer (Phase 4)
│   │   ├── Scene.tsx              Canvas, camera, lights
│   │   ├── Nodes.tsx               instanced mesh nodes
│   │   ├── Links.tsx               line-segment links
│   │   ├── Packets.tsx             point-sprite packets, shader lerp
│   │   └── useSimFrame.ts          useFrame hook
│   │
│   ├── state/                    (Phase 5)
│   │   ├── simStore.ts            run status, tick, speed, stats, incidents
│   │   └── uiStore.ts             selection, hover, camera mode, panels
│   │
│   └── ui/                       (Phase 5)
│       ├── ControlBar.tsx         play/pause/speed/step, scenarios, chaos
│       ├── TimelineScrubber.tsx   scrub zones
│       ├── Inspector.tsx          node/link/packet detail
│       └── IncidentFeed.tsx       live incident list
│
├── (10 test files colocated under src/, 73 tests total)
│
└── docs/
    └── certification/
        ├── phase-reports/          PHASE_0_REPORT.md … PHASE_6_REPORT.md
        ├── phase-audits/           PHASE_1_AUDIT.md … PHASE_6_AUDIT.md
        ├── phase-certifications/   PHASE_4_CERTIFICATION.md … PHASE_6_CERTIFICATION.md
        └── release/                NEONPULSE_V1_CERTIFICATION.md, RELEASE_CERTIFICATION.md,
                                     RELEASE_AUDIT.md, RELEASE_MANIFEST.md
```

Deliberately absent (measurement-gated, not tripped): `src/engine/workerProtocol.ts`,
`src/engine/simWorker.ts` — tick p95 well under the Web Worker trip condition.

Source of truth for design/process, kept at repo root: `IMPLEMENTATION_SPEC_FINAL.md`,
`IMPLEMENTATION_MANIFEST.md`, `TASKS.md`, `BLUEPRINT.md`.
