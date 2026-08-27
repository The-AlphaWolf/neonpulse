# NEONPULSE v1.0 — Release Manifest

Authoritative inventory of what ships as v1.0, verified against
`IMPLEMENTATION_MANIFEST.md` in an independent audit on 2026-08-27.
Companion documents: `RELEASE_CERTIFICATION.md` (verdict), `RELEASE_AUDIT.md` (evidence).

```yaml
project: neonpulse
version: 1.0.0
spec: IMPLEMENTATION_SPEC_FINAL.md
spec_version: RFC-1.0
spec_status: frozen
certified: 2026-08-27
verdict: CERTIFIED FOR v1.0 RELEASE
blockers_outstanding: 0
source_files: 39
source_lines: 5374
tests: 73
test_files: 10
```

---

## 1. Shipped file inventory

All 39 files under `src/`, verified present and conformant. `phase` is the owning phase
from `IMPLEMENTATION_MANIFEST.md` §1.

### Root (Phase 0)

| Path | Lines | Notes |
|---|---|---|
| `index.html` | — | Vite entry |
| `package.json` | — | 6 runtime deps, 5 dev deps + type/lint support. No others. |
| `tsconfig.json` | — | `strict`, `isolatedModules`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch` |
| `vite.config.ts` | — | vitest config inline |
| `.eslintrc.cjs` | — | encodes the §2.3 dependency table as one allow-list per module |
| `src/main.tsx` | 9 | ReactDOM bootstrap only |
| `src/App.tsx` | 57 | layout shell; constructs `SimController`; calls `simStore.init` |

### `src/sim/` — simulation core (Phase 1; `serialize.ts` Phase 2)

| Path | Lines | Owns |
|---|---|---|
| `types.ts` | 177 | all shared interfaces; single source of truth |
| `rng.ts` | 17 | mulberry32; the only randomness in `sim/` |
| `graph.ts` | 180 | topology generation, adjacency, positions |
| `routing.ts` | 259 | Dial's bucket-queue Dijkstra over prebuilt CSR; staged recompute *(touched: 6)* |
| `traffic.ts` | 56 | deterministic spawn schedule |
| `packets.ts` | 286 | SoA pool, ring queues, congestion, drops, cascade rule *(touched: 3)* |
| `world.ts` | 143 | `createWorld`, `applyEvent`, `tick` |
| `hash.ts` | 152 | `hash`, `hashParts`, `hashTriple` |
| `serialize.ts` | 344 | binary serialize/deserialize, `FORMAT_VERSION = 2` |

### `src/timeMachine/` — record, seek, replay (Phase 2)

| Path | Lines | Owns |
|---|---|---|
| `eventLog.ts` | 58 | append-only event log |
| `snapshots.ts` | 120 | banded budgeted store; band constants at top of file |
| `timeline.ts` | 125 | seek and replay; **branch truncation** *(touched: certification — §3)* |

### `src/chaos/` — failure vocabulary (Phase 3)

| Path | Lines | Owns |
|---|---|---|
| `chaosEvents.ts` | 60 | failure event constructors |
| `scenarios.ts` | 124 | seeded scenario scripts; own PRNG instance |
| `incidents.ts` | 222 | `IncidentDetector`; derived stable ids |

### `src/engine/` — the sim/render boundary (Phase 4)

| Path | Lines | Owns |
|---|---|---|
| `bridge.ts` | 122 | `RenderBuffers` and `fillBuffers` |
| `simController.ts` | 237 | sole owner of World, EventLog, SnapshotStore, Timeline, IncidentDetector *(touched: 6, certification — §3)* |

### `src/render/` — Three.js layer (Phase 4)

| Path | Lines | Owns |
|---|---|---|
| `Scene.tsx` | 99 | Canvas, camera, lights |
| `Nodes.tsx` | 51 | InstancedMesh nodes, 20 tri/instance (≤ 80) |
| `Links.tsx` | 45 | LineSegments, two half-segments per link |
| `Packets.tsx` | 86 | point sprites, `aPrev`/`aCurr`, shader lerp |
| `useSimFrame.ts` | 91 | `useFrame` hook; writes `uAlpha` only, per frame |

### `src/state/` and `src/ui/` (Phase 5)

| Path | Lines | Owns |
|---|---|---|
| `state/simStore.ts` | 141 | run status, tick, speed, window bounds, stats, incidents, `init` |
| `state/uiStore.ts` | 34 | selection, hover, camera mode, panel visibility |
| `ui/ControlBar.tsx` | 103 | play/pause/speed/step, scenarios, chaos buttons |
| `ui/TimelineScrubber.tsx` | 87 | three zones from `fastWindowStart` and `windowStart` |
| `ui/Inspector.tsx` | 82 | node/link/packet detail |
| `ui/IncidentFeed.tsx` | 40 | live incident list |

### Test suite (10 files, 73 tests)

| Path | Lines | Suite ids |
|---|---|---|
| `sim/world.test.ts` | 202 | T1, T10, structural guarantees, target-scale measurement |
| `sim/routing.test.ts` | 258 | T4, T4b, degenerate-topology edge cases |
| `sim/packets.test.ts` | 226 | T5, T5b, T6 |
| `sim/serialize.test.ts` | 184 | T3 |
| `timeMachine/timeline.test.ts` | 404 | T2, T2b, band retention, branching, target-scale measurement |
| `chaos/chaos.test.ts` | 261 | T7 |
| `chaos/incidents.test.ts` | 173 | T8 |
| `engine/bridge.test.ts` | 72 | T9 |
| `engine/simController.test.ts` | 125 | **T11 — new, §3** |
| `state/simStore.test.ts` | 12 | pre-`init` guard |

**Merge-gate tests** `T1`, `T2`, `T2b` — all passing.

### Deliberately absent (gated, `gate_web_worker` not tripped)

| Path | Status |
|---|---|
| `src/engine/workerProtocol.ts` | **not built** — tick p95 0.6–1.0 ms ≪ 4 ms trip condition |
| `src/engine/simWorker.ts` | **not built** — same gate |

Verified absent, and a repository-wide scan for `ToWorker`, `FromWorker`, `new Worker`,
`postMessage`, `SharedArrayBuffer` and `worker_threads` returns zero hits in `src/`.

---

## 2. Public API surface as shipped

Every symbol in `IMPLEMENTATION_MANIFEST.md` §3 is exported exactly once from its
RFC-designated file. Exports beyond that list, with their authorisation:

| Symbol | File | Authorisation |
|---|---|---|
| `RoutingStageState` | `sim/types.ts` | §11 item 5 / §12.6 staged recompute — addendum |
| `STAGED_DESTS_PER_TICK`, `beginOrRestartRoutingStage`, `advanceRoutingStage`, `isRoutingStageActive`, `statusPenalty` | `sim/routing.ts` | §11 item 5 + §13 invariant 6 — addendum |
| `MAX_BASE_LATENCY` | `sim/graph.ts` | §13 invariant 6 named constant — addendum |
| `CASCADE_UTIL_THRESHOLD`, `CASCADE_SUSTAIN_TICKS`, `CASCADE_DEGRADE_FACTOR`, `createPacketPool`, `flushLinkInFlight` | `sim/packets.ts` | §7.3 / §13 invariant 6 — addendum |
| `hashTriple` | `sim/hash.ts` | §4.8 derived incident ids — addendum |
| `createRenderBuffers` | `engine/bridge.ts` | §8.1 construction — addendum |
| `SimStatus` | `engine/simController.ts` | §9.1 store status — addendum |
| `useSimStore`, `useUiStore` | `state/*` | §9.1 store hooks — addendum |
| `SimController` Phase 5 members (`getStatus`…`trafficBurstAt`, `loadScenario`, `devStats`) | `engine/simController.ts` | §9.1/§9.2 + §11 dev HUD; documented in `PHASE_5_REPORT.md` |
| `SimMeshRefs`, `useSimFrame`, `Nodes`, `Links`, `Packets`, `Scene`, UI components | `render/*`, `ui/*` | module-internal composition; §3 is not an exhaustive export manifest |
| `EventLog.advance` | `timeMachine/eventLog.ts` | **undocumented in the addendum** — finding F-2; keeps append validation in sync without holding a World reference |
| `SnapshotStore.getConfig` | `timeMachine/snapshots.ts` | **undocumented in the addendum** — finding F-2; gives `config` exactly one owner per §6.2 |
| `Timeline.truncateAfter` | `timeMachine/timeline.ts` | **added by this certification** — §3 below |

---

## 3. Change record — this certification

One blocker fix. 17 lines of production code across two existing files, plus one new test
file. No new module, no new dependency, no renamed or removed export, no behaviour change
on any non-branching path.

### `src/timeMachine/timeline.ts` — +12 lines (1 new method)

Adds `truncateAfter(tick)`, implementing the two calls `IMPLEMENTATION_SPEC_FINAL.md` §6.4
names verbatim, plus the scrubber-extent reset §12.5 requires:

```ts
truncateAfter(tick: Tick): void {
  this.log.truncateAfter(tick);
  this.snapshots.truncateAfter(tick);
  this.latestTick = tick;
  this.captureDeferred = false;
}
```

**API delta:** `Timeline` gains a fourth public method. Manifest §3 lists
`Timeline: [seek, maxTick, onTick]`. The addition implements an already-normative spec
section that had an unfulfilled acceptance criterion; it is placed on `Timeline` because
that class already solely owns the log, the snapshot store and the extent.

### `src/engine/simController.ts` — +5 lines net (1 field, 1 line in `seek`, 1 guard, `inject` rerouted)

```ts
private branchPending = false;                            // new field

seek(t: Tick): void {
  this.branchPending = t < this.timeline.maxTick();       // arm on a backward seek
  ...
}

inject(e: SimEvent): void {
  this.appendAt([{ ...e, tick: this.world.tick + 1 }]);   // was: this.log.append(...)
}

private appendAt(events: SimEvent[]): void {
  if (this.branchPending) {                               // consume on the next input
    this.branchPending = false;
    this.timeline.truncateAfter(this.world.tick);
  }
  for (const e of events) this.log.append(e);
}
```

**No public API delta.** `SimController`'s surface is unchanged.

### `src/engine/simController.test.ts` — new file, 125 lines, 5 tests (T11)

Regression coverage for the branch semantics on the shipping path. Manifest §5's `tests:`
table gains a row:

```yaml
- {id: T11, file: src/engine/simController.test.ts, phase: certification, kind: branching}
```

(`src/state/simStore.test.ts` is likewise not in manifest §5 — a pre-existing Phase 5
addition, listed here for completeness.)

### Verification of the change

| | |
|---|---|
| Test count | 68 → **73** (the 5 new cases) |
| Suite | **10/10 files, 73/73 tests pass** |
| `tsc --noEmit` | exit 0 |
| `eslint . --ext .ts,.tsx` | exit 0 |
| `npm run build` | exit 0 |
| Guard disabled | 2 of 5 new cases fail — the tests are load-bearing |
| Determinism re-verified | 2,500 chaos-laced ticks at target scale, `hashParts` identical at every checkpoint |

---

## 4. Dependencies as shipped

```yaml
runtime:
  react: ^19.2.8
  react-dom: ^19.2.8
  three: ^0.185.1
  "@react-three/fiber": ^9.7.0
  "@react-three/drei": ^10.7.8
  zustand: ^5.0.15
dev:
  typescript: ^6.0.3
  vite: ^8.2.2
  "@vitejs/plugin-react": ^6.1.0
  vitest: ^4.1.11
  eslint: ^8.57.1
type_and_lint_support:
  "@types/node": ^26.4.0
  "@types/react": ^19.2.18
  "@types/react-dom": ^19.2.5
  "@typescript-eslint/eslint-plugin": ^8.68.0
  "@typescript-eslint/parser": ^8.68.0
audit: 0 vulnerabilities (npm install, 236 packages audited)
forbidden_present: none
```

No lodash, no date library, no UI kit — panels are plain CSS, as §12.0 requires.

---

## 5. Build output

```
dist/index.html                    0.32 kB │ gzip:   0.23 kB
dist/assets/index-Ci6-eYBC.js  1,135.92 kB │ gzip: 313.49 kB
595 modules transformed · built in 3.33s
```

One advisory: `Some chunks are larger than 500 kB after minification`. Bundler size hint,
not an error; three.js dominates the bundle.

---

## 6. Recorded measurements (this session)

| Metric | Value |
|---|---|
| `tick_cost_ms` @ target scale | 0.673 (K-derivation run: 0.586) |
| `tick_p95_ms` | 0.6–1.0 |
| `K` (derived) | 426 |
| `routing_sweep_ms` (full 500-dest) | 17.219 |
| `routing_stutter_after_staging_ms` | 13.1–15.8 |
| `snapshot_bytes` | 437,210 |
| worst band-A seek | 224.8 ms |
| `retained_minutes` | 126.3 (38.4 MB of 64 MB) |
| links @ 500 nodes | 1,990 |
| `triangles` | ≤ 30,000 (analytic bound) |
| `fps_1x` / `fps_2x` / `fps_4x` | **null** — no compositing browser in this environment |
| `gate_staged_routing` | tripped → staged recompute built |
| `gate_web_worker` | not tripped → worker correctly not built |

---

## 7. Known gaps carried into v1.0

| Id | Gap | Impact |
|---|---|---|
| F-1 | Snapshot size 27% under the ~600 KB estimate, outside "~20%" | favourable — buys more retained history |
| F-2 | `EventLog.advance` / `SnapshotStore.getConfig` missing from the manifest §3 addendum | documentation only |
| F-3 | T8 re-walks ticks rather than driving a real `Timeline.seek` | integration verified independently in this audit |
| F-4 | Seeking exactly onto a snapshot tick leaves the incident feed empty | cosmetic; within §7.4's "across the replayed range" |
| F-5 | Project is not under version control; no `.gitignore` | recommend `git init` before tagging |
| — | fps and `renderer.info` not independently measurable | pre-existing environment limit; confirm on target hardware |

None affects determinism, replay correctness, or the module boundary rules.
