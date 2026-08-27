# NEONPULSE v1.0 — Release Ready

**Status:** READY TO PUSH v1.0.0
**Packaged:** 2026-08-27
**Authority:** `IMPLEMENTATION_SPEC_FINAL.md` (RFC-1.0, frozen), `docs/certification/release/RELEASE_CERTIFICATION.md`

Architecture freeze intact. No architecture, behavior, API, simulation, rendering, replay,
routing, serialization, or performance code was touched in this packaging pass. Only
release metadata, documentation organization, and version control were added.

---

## Phase summary

| Phase | Scope | Status |
|---|---|---|
| 0 | Project scaffold, tooling, RFC baseline | ✅ certified |
| 1 | Core simulation loop, deterministic tick engine | ✅ certified |
| 2 | Event log, snapshot store, serialization | ✅ certified |
| 3 | Routing, topology, packet lifecycle | ✅ certified |
| 4 | Rendering (three.js / R3F), scene graph | ✅ certified |
| 5 | Replay, scrubber, seek, incident detection | ✅ certified |
| 6 | Chaos injection, scenarios, worker gating (Phase 7 worker correctly absent) | ✅ certified |
| Release | Independent release audit; one blocker (B-1) found, fixed, regression-tested | ✅ certified |

Full detail: `docs/certification/phase-reports/`, `docs/certification/phase-audits/`,
`docs/certification/phase-certifications/`, `docs/certification/release/`.

---

## Major implemented capabilities

- Deterministic fixed-tick simulation core, chaos-safe (2,500 chaos-laced ticks hash-identical)
- Event-sourced timeline: append, seek, rewind-then-inject branch truncation (§6.4, fixed this release)
- Snapshot-based fast-seek (band A) with binary serialization, round-trip hash-equal
- Routing across a 500-node / ~1,990-link topology, full sweep in 17.2 ms
- Live three.js/R3F rendering: single canvas, WebGL2, fixed draw-call/triangle budget
- Playback controls: pause, step, 0.5×/1×/2×/4×, three built-in scenarios, five chaos injectors
- Incident detection wired to replay via `Timeline.seek` observer
- Scrubber + Inspector UI over the full retained history window

---

## Performance measurements (from `RELEASE_CERTIFICATION.md`)

| Metric | Measured | Criterion | Verdict |
|---|---|---|---|
| Steady-state tick cost @ target scale | 0.673 ms | ≤ 4 ms | ✅ |
| Tick p95 | 0.6–1.0 ms | ≤ 4 ms | ✅ |
| Full 500-destination routing sweep | 17.219 ms | > 30 ms flags a heap | ✅ |
| Topology-event stutter, staged | 13.1–15.8 ms | ≤ 20 ms | ✅ |
| Derived K | 426 | `floor(250 / tickMs)` | ✅ |
| Snapshot size @ target scale | 437,210 B | ~600 KB ± ~20% | ⚠️ 27% under (favourable, F-1) |
| Worst band-A seek | 224.8 ms | ≤ 250 ms | ✅ |
| Retained history | 126.3 min in 38.4 MB | > 20 min in 64 MB | ✅ |
| Links generated @ 500 nodes | 1,990 | ~2,000 | ✅ |
| Packet conservation @ 499,907 spawned | exact | spawned = delivered+dropped+inFlight+queued | ✅ |
| Triangles @ target scale | ≤ 30,000 (analytic) | < ~50,000 | ✅ bound |
| fps @ 1×/2×/4× | not measurable | 60 / recorded / recorded | ⚠️ environment (no compositing browser) |

---

## Replay determinism guarantees

- 2,500 chaos-laced ticks at target scale: `hashParts` identical at every checkpoint
- 12/12 seeks hash-equal to live simulation state
- Serialize → deserialize round-trip: hash-equal; twin runs identical for 500 further ticks
- Corrupted snapshot headers rejected (both tested corruption cases)
- Backward-seek-then-inject correctly truncates the abandoned timeline (B-1 fix): event
  count and re-seek both verified against the live-driven expectation, 5/5 regression cases

---

## Known non-blocking caveats (exactly as certified — `RELEASE_AUDIT.md` §9)

**F-1 — Snapshot size is 27% under the §6.5 estimate, outside the stated "~20%".**
Favourable: buys more retained history at the same budget. No action.

**F-2 — Two public methods are undocumented in the manifest §3 addendum.**
`EventLog.advance(tick)` and `SnapshotStore.getConfig()` are load-bearing, source-commented,
but absent from §3's method lists. Documentation gap, not a code defect. Recorded in
`RELEASE_MANIFEST.md` §2.

**F-3 — T8's "replay parity" does not exercise a replay.**
`incidents.test.ts` re-walks ticks with a fresh detector rather than wiring
`detector.onTick` through `Timeline.seek` as §12.3 literally names. Verified independently
in the release audit via a real `Timeline.seek` with the observer wired; holds. Candidate
for promotion into the suite post-v1.

**F-4 — Seeking exactly onto a snapshot tick leaves the incident feed empty.**
`Timeline.seek` replays `(snapshotTick, target]`; a target landing exactly on a retained
snapshot replays zero ticks, so the freshly-reset detector observes nothing. Within spec
(§7.4 scopes rebuild to "across the replayed range"). Cosmetic; out of scope under freeze.

**F-5 — fps and `renderer.info` are uncertified.**
No compositing browser available in the certification environment. Draw calls (3),
triangle count (≤ 30,000), and the no-per-packet-`Matrix4` rule are established by source
review and T9. The 60 fps criterion is not independently confirmed — confirm on target
hardware before shipping to users.

---

## Final artifact inventory

```
.editorconfig
.gitattributes
.gitignore
LICENSE
README.md
CHANGELOG.md
RELEASE_NOTES_v1.0.md
PROJECT_STRUCTURE.md
RELEASE_READY.md
index.html
package.json / package-lock.json
tsconfig.json
vite.config.ts
src/                                    (39 manifest-listed source files)
docs/certification/phase-reports/       PHASE_0_REPORT.md … PHASE_6_REPORT.md
docs/certification/phase-audits/        PHASE_1_AUDIT.md … PHASE_6_AUDIT.md
docs/certification/phase-certifications/PHASE_4_CERTIFICATION.md … PHASE_6_CERTIFICATION.md
docs/certification/release/             NEONPULSE_V1_CERTIFICATION.md, RELEASE_AUDIT.md,
                                         RELEASE_CERTIFICATION.md, RELEASE_MANIFEST.md
dist/                                   build output, git-ignored
```

---

## Final validation — this session, fresh

| Command | Result |
|---|---|
| `npx tsc --noEmit` | ✅ zero errors |
| `npx eslint . --ext .ts,.tsx` | ✅ zero errors |
| `npx vitest run` | ✅ 73/73 tests, 10/10 files |
| `npm run build` | ✅ built in 856ms (one advisory: main chunk > 500 kB, three.js; non-blocking) |
| Working tree | clean after initial commit |
| `dist/` | git-ignored |
| Git tag | `v1.0.0` (annotated) |

---

## Verdict

**READY TO PUSH v1.0.0**
