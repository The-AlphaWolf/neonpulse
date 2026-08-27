# Changelog

All notable changes to NEONPULSE are documented here. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/).

## [1.0.0] — 2026-08-27

Certified release. See `docs/certification/release/` for full audit trail.

### Added — Phase 0: Scaffold
- Project scaffold (Vite + React 19 + TypeScript, strict mode), module-boundary
  ESLint rules generated from one allow-list table per module.

### Added — Phase 1: Simulation Core
- Deterministic network simulation: topology generation, mulberry32 RNG,
  Dial's bucket-queue Dijkstra routing over a prebuilt CSR adjacency list,
  packet pool (SoA) with congestion/drop/cascade rules, tick loop.
- **Fixed:** bucket-queue decrease-key bug causing incomplete routing
  (per-node linked-list slot reused instead of per-insertion) — see
  `docs/certification/phase-reports/PHASE_1_REPORT.md`.

### Added — Phase 2: Time Machine
- Binary serialize/deserialize (`FORMAT_VERSION = 2`), append-only event log,
  memory-budgeted banded snapshot store, seek/replay timeline.
- **Fixed:** `deserialize` free-list ordering (LIFO, not sorted) to preserve
  slot-reuse determinism across save/load.

### Added — Phase 3: Chaos Engine
- Failure-event vocabulary, three seeded chaos scenarios, emergent
  overload-cascade rule, read-only `IncidentDetector`.

### Added — Phase 4: Rendering
- Sim/render bridge (`engine/bridge.ts`), `SimController` as sole owner of
  World/EventLog/SnapshotStore/Timeline/IncidentDetector, Three.js render
  layer (instanced nodes, line-segment links, point-sprite packets with
  shader-interpolated glide).

### Added — Phase 5: UI and State
- `simStore` / `uiStore` (zustand), control bar (play/pause/speed/step,
  scenarios, chaos triggers), timeline scrubber, inspector panel, incident
  feed.

### Added — Phase 6: Performance Hardening
- Dev HUD: tick p95, `fillBuffers` time.
- Staged routing recompute (gate tripped: routing-sweep stutter measured
  above threshold).
- Web Worker **not built** — gate did not trip (tick p95 0.6–1.0 ms, well
  under the 4 ms trip condition).

### Fixed — Release Certification
- `Timeline.truncateAfter(tick)` added, implementing the branch-truncation
  behaviour `IMPLEMENTATION_SPEC_FINAL.md` §6.4 specified but which had no
  test coverage: a backward seek followed by a new event now correctly
  truncates the log/snapshots/extent instead of leaving stale future entries
  reachable. `SimController.inject` routes through the new
  `appendAt`/`branchPending` guard. +17 lines across two files, +1 new test
  file (`engine/simController.test.ts`, T11, 5 tests). No public API change.

### Packaging — this release
- Added `.gitignore`, `.editorconfig`, `.gitattributes`, `LICENSE` (MIT),
  `README.md`.
- Reorganized all phase/release certification documents under
  `docs/certification/`.
- Initialized git repository, tagged `v1.0.0`.
