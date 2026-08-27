# NEONPULSE v1.0 — Release Notes

**Verdict:** CERTIFIED FOR v1.0 RELEASE (0 blockers outstanding)
Certified 2026-08-27. Full record: `docs/certification/release/NEONPULSE_V1_CERTIFICATION.md`,
`RELEASE_CERTIFICATION.md`, `RELEASE_AUDIT.md`, `RELEASE_MANIFEST.md`.

NEONPULSE is a deterministic, replayable network-simulation visualizer: a live packet-routing
sim rendered in Three.js, with a scrubbable time machine and a seeded chaos-injection engine
for triggering and inspecting cascading failures.

## Phase summary

| Phase | Scope | Status |
|---|---|---|
| 0 | Scaffold, module-boundary lint enforcement | Complete |
| 1 | Simulation core (graph, routing, packets, tick loop) | Complete |
| 2 | Time Machine (serialize, event log, snapshots, seek/replay) | Complete |
| 3 | Chaos Engine (failure events, scenarios, incident detection) | Complete |
| 4 | Rendering (sim/render bridge, Three.js scene) | Complete |
| 5 | UI and State (control bar, scrubber, inspector, incident feed) | Complete |
| 6 | Performance hardening (measurement-gated: staged routing built, Web Worker gate not tripped) | Complete |
| Release certification | Branch-truncation fix (`Timeline.truncateAfter`) | Complete |

## Major capabilities

- Deterministic tick-based network simulation (mulberry32-seeded), up to target scale
  (500 nodes, 1,990 links) with Dijkstra routing over a prebuilt CSR adjacency list.
- Overload-cascade rule: sustained congestion above threshold degrades a link's effective
  capacity.
- Time Machine: binary snapshot format (`FORMAT_VERSION = 2`), banded/budgeted snapshot
  retention, scrub-and-replay, and branch truncation on backward-seek-then-new-event.
- Chaos Engine: three seeded failure scenarios, derived stable incident ids, live incident
  feed.
- Three.js rendering: instanced nodes, two-tone link segments, shader-interpolated packet
  glide between snapshots — zero steady-state React re-renders by construction (refs +
  direct store reads + `textContent` HUD writes).
- Dev HUD: tick p95, `fillBuffers` time, draw/triangle counts.

## Performance (measured this session)

| Metric | Value |
|---|---|
| Tick cost @ target scale | 0.673 ms (K-derivation run: 0.586 ms) |
| Tick p95 | 0.6–1.0 ms |
| Full routing sweep (500 destinations) | 17.219 ms |
| Routing stutter after staging | 13.1–15.8 ms |
| Snapshot size | 437,210 bytes |
| Worst band-A seek | 224.8 ms |
| Retained history | 126.3 minutes (38.4 MB of a 64 MB budget) |
| Links @ 500 nodes | 1,990 |
| Triangles (analytic bound) | ≤ 30,000 |
| Web Worker gate | not tripped — not built |
| Staged routing gate | tripped — built |

fps at 1×/2×/4× and live `renderer.info` draw/triangle counts were **not independently
measurable** in the certifying environment (no compositing browser; see Known Caveats).

## Replay determinism guarantees

- Full re-simulation from a seed and the event log reproduces identical `hashParts` output
  at every checkpoint (verified over 2,500 chaos-laced ticks at target scale, this session).
- Snapshot deserialize reconstructs the packet-pool free list in true LIFO order, not a
  sorted approximation — required for slot-reuse determinism across save/load.
- Backward seek followed by a new event correctly truncates the log, snapshots, and extent
  (`Timeline.truncateAfter`); regression-covered by `engine/simController.test.ts` (T11,
  5 tests) — 2 of the 5 fail with the guard disabled, i.e. load-bearing.

## Known non-blocking caveats (carried exactly as certified)

| Id | Gap | Impact |
|---|---|---|
| F-1 | Snapshot size 27% under the ~600 KB estimate | Favourable — more retained history than projected |
| F-2 | `EventLog.advance` / `SnapshotStore.getConfig` missing from the manifest §3 addendum | Documentation only |
| F-3 | T8 re-walks ticks rather than driving a real `Timeline.seek` | Integration verified independently in the release audit |
| F-4 | Seeking exactly onto a snapshot tick leaves the incident feed empty | Cosmetic; within spec §7.4's "across the replayed range" |
| F-5 | Project was not under version control before this packaging pass | Resolved by this release (`git init` + `v1.0.0` tag) |
| — | fps and `renderer.info` not independently measurable | Pre-existing environment limit (no compositing browser); confirm on target hardware |

Additional verification-gap and documentation-only debt (fps/visual acceptance checks,
minor manifest/task-doc wording drift) is tracked in `NEONPULSE_V1_TECH_DEBT.md` — none of
it affects determinism, replay correctness, or module boundaries.

## Final artifact inventory

- 39 source files under `src/`, 5,374 lines.
- 10 test files, 73 tests — all passing.
- Build: `dist/index.html` (0.32 kB), `dist/assets/index-*.js` (1,135.92 kB, gzip 313.49 kB),
  595 modules, ~3.3 s build time. One bundler size advisory (three.js dominates); not an
  error.
- 0 npm audit vulnerabilities (236 packages).
- No forbidden dependencies: no lodash, no date library, no UI kit — panels are plain CSS.

See `PROJECT_STRUCTURE.md` for the full file tree and `docs/certification/release/RELEASE_MANIFEST.md`
for the authoritative per-file inventory.
