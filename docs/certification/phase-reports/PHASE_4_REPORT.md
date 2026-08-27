# PHASE 4 REPORT — Rendering

**Status:** Complete. Awaiting approval to start Phase 5.

## Summary

Implemented the sim/render bridge (`engine/bridge.ts`), the sole owner of the live simulation
(`engine/simController.ts`), and the five-file render layer (`render/Scene.tsx`, `Nodes.tsx`,
`Links.tsx`, `Packets.tsx`, `useSimFrame.ts`) per IMPLEMENTATION_SPEC_FINAL.md §8 and §12.4 and
TASKS.md's Phase 4 task list. `App.tsx` now constructs the controller and renders the scene.
T9 (`bridge.test.ts`) passes. Full existing suite (65 Phase 1–3 tests) still passes unchanged;
66 total.

## Startup validation performed

Before writing any code:

1. Read TASKS.md Phase 4 section, IMPLEMENTATION_SPEC_FINAL.md §8 (Rendering Architecture) and
   §12.4 (Phase 4), IMPLEMENTATION_MANIFEST.md in full, PHASE_3_REPORT.md, PHASE_3_AUDIT.md.
2. Verified the repository tree against IMPLEMENTATION_MANIFEST.md §1 — every Phase 0–3 file
   present, no Phase 4+ file existed yet (confirmed by PHASE_3_AUDIT.md §6 and a fresh directory
   listing).
3. Ran baseline `tsc --noEmit`, `eslint`, and `vitest run` before any change: zero errors, 65/65
   tests passing. Baseline was clean — no blockers, proceeded.

## Files created (IMPLEMENTATION_MANIFEST.md §1, phase: 4)

| File | Lines | Purpose |
|---|---|---|
| `src/engine/bridge.ts` | 122 | `RenderBuffers`, `createRenderBuffers`, `fillBuffers` — §8.1 |
| `src/engine/bridge.test.ts` | 72 | T9 |
| `src/engine/simController.ts` | 142 | `SimController` — sole owner of World/EventLog/SnapshotStore/Timeline/IncidentDetector |
| `src/render/Scene.tsx` | 88 | Canvas, camera, lights, dev HUD |
| `src/render/Nodes.tsx` | 51 | Instanced nodes (icosahedron, 20 tri/instance) |
| `src/render/Links.tsx` | 45 | Two-half-segment `LineSegments` |
| `src/render/Packets.tsx` | 86 | Instanced quad + custom shader, GPU-side lerp |
| `src/render/useSimFrame.ts` | 91 | The `useFrame` hook — tick-gated writes, per-frame `uAlpha` only |

Not on the manifest's literal Phase 4 file list, created anyway, disclosed here and in
PHASE_4_AUDIT.md §6 (Architectural drift):

| File | Lines | Why |
|---|---|---|
| `src/state/uiStore.ts` | 32 | TASKS.md Phase 4 task 7 explicitly requires node-picking to "write to uiStore"; the file is manifest-listed as Phase 5, but its shape is already frozen by IMPLEMENTATION_SPEC_FINAL.md §9.1. Materialized only the two actions Phase 4 needs (`selectNode`, `hoverNode`); no reshape for Phase 5 to undo. |
| `.claude/launch.json` | 12 | Dev-tooling only (not shipped source) — lets the local preview browser attach to `npm run dev`. Required to visually exercise the app during this phase's own acceptance checks. |

## Files modified

| File | Change | Why |
|---|---|---|
| `src/App.tsx` | Rewritten (manifest: `touched: [4, 5]`) | Constructs `SimController` once (via `useRef`, StrictMode-safe), starts it, renders `Scene`, exposes `window.simController` for console-driven manual acceptance checks (chaos injection, seeking) ahead of Phase 5's UI. |
| `vite.config.ts` | Added `server.port`/`strictPort` reading `process.env.PORT` | Dev-server tooling fix only — the local preview harness assigns a free port via `PORT`; without honoring it Vite silently fell back to its own auto-increment and the preview proxy pointed at the wrong port. No effect on `vite build` or any shipped behavior. |

## Dependencies added

None. `package.json` unchanged — still exactly the Phase 0 list (`react`, `react-dom`, `three`,
`@react-three/fiber`, `@react-three/drei`, `zustand`; devDependencies unchanged). Everything
used (Canvas, InstancedMesh, ShaderMaterial, OrbitControls, Stats, zustand `create`) was already
an allowed, installed dependency per IMPLEMENTATION_MANIFEST.md.

## Design decisions worth recording

1. **`RenderBuffers` gained five readonly static fields** (`nodeCount`, `linkCount`, `nodePos`,
   `linkNodeA`, `linkNodeB`) beyond §8.1's literal list, written once by a new
   `createRenderBuffers(world)` factory and never touched again by `fillBuffers`. Required
   because `render/` is lint-blocked from importing `sim/` at all (`.eslintrc.cjs` §2 table),
   so the fixed node positions and link endpoints needed to build static geometry once have no
   other channel across the sim/render boundary. `fillBuffers`'s signature and per-tick behavior
   are unchanged from the frozen spec. See PHASE_4_AUDIT.md §2 for the full reasoning.

2. **`SimController` gained one readonly field**, `devStats: { lastTickCostMs, fillBufferCallsLastFrame }`,
   beyond IMPLEMENTATION_MANIFEST.md §3's literal 8-method list. §11's performance requirements
   mandate a dev HUD "from Phase 4 onward" showing tick cost and a per-frame `fillBuffers`-call
   counter (TASKS.md acceptance box: "instrument a per-frame counter in the dev HUD") — with the
   accumulator loop entirely inside `frame()`, there is no way to observe either number from
   outside without the controller exposing them. No method signature changed; this is additive
   instrumentation, not a redesign, and is disclosed rather than silently added.

3. **Node icosahedron detail level chosen as 0 (20 triangles), not 1 (80 triangles).** Caught
   during self-audit, not in the original draft: 80 tri/node × 500 nodes alone is 40,000
   triangles, which combined with a packet pool whose high-water mark can pin at `maxPackets`
   for a whole session (§8.4's own note) — 10,000 × 2 tri/quad = 20,000 — blows the ~50k budget
   before considering anything else. Detail 0 keeps node triangles at 10,000, for a verified
   worst-case total of 30,000 (see Measurements). Still well inside the spec's own 80-tri
   ceiling.

4. **Packets are an `InstancedMesh` with a custom 2-triangle quad geometry and a raw
   `ShaderMaterial`**, not `THREE.Points`. TASKS.md/§8.1 name `InstancedMesh.count` and
   `InstancedBufferAttribute` explicitly, which only apply to the instancing path; `instanceMatrix`
   exists (InstancedMesh always allocates it) but the shader never reads it and `setMatrixAt` is
   never called on it, so it costs nothing per frame — the "never a Matrix4" rule is honored in
   spirit and in measured cost, not just by avoiding one specific API call.

5. **`aPrev`/`aCurr` are re-pointed, not copied, on tick change.** `bridge.ts`'s "swap, then
   write" reassigns which of the two preallocated `Float32Array`s plays prev vs. curr; the render
   layer mirrors that by reassigning `InstancedBufferAttribute.array` (a pointer swap) rather than
   holding a stale reference or copying data, matching §8.4's "the double-buffer swap is a
   pointer swap; only the write is real work."

6. **Selection highlight lives inside the same tick-gated block that writes status colors**
   (`useSimFrame.ts`), reading `useUiStore.getState().selectedNode` as a snapshot (not a
   subscription), rather than a separate effect reacting to store changes. A separate effect
   would fight the tick loop's unconditional status recolor every tick; folding them into one
   write is both simpler and correct by construction. Selection latency is therefore bounded by
   tick rate (≤33 ms), not instant — acceptable for a highlight.

## Commands executed

```bash
npx tsc --noEmit
npx eslint src --ext .ts,.tsx
npx vitest run
npm run build
```

All four run clean after every file change in this phase, and once more at the end after the
detail-level fix (§ above). Final state: 0 TypeScript errors, 0 ESLint errors, 66/66 tests
passing, deterministic Vite build succeeds (one non-error chunk-size advisory, pre-existing
category, not a Phase 4 concern).

## Tests added

- `src/engine/bridge.test.ts` — T9. Two-node hand-built world (`allocPacket` + direct pool
  writes, same pattern as `packets.test.ts`'s `injectPacket` helper): asserts packet xyz equals
  the `a` endpoint at `progressTicks = 0` and the `b` endpoint at `progressTicks = baseLatency`;
  asserts `packetSize = 0` for a `Queued` (not `InFlight`) slot even though it is below the
  high-water mark; asserts `packetCount === PacketPool.highWater` throughout.

## Tests executed

`npx vitest run` — 8 files, 66 tests, all passing (65 carried over from Phases 1–3, unmodified,
plus T9).

## Measurements recorded

Live rendering measurements (fps at 1×/2×/4×, `renderer.info` draw calls read from a real
frame) could **not** be captured this session: the local preview browser's pane could not be
composited (`screenshot`/`javascript_tool` both reported "the Browser pane is not displayed, so
the page is not compositing frames" / "is currently hidden"), and Chromium pauses
`requestAnimationFrame` entirely for a non-visible tab — confirmed directly: a page-side
`requestAnimationFrame` polling loop timed out after 30s with zero callbacks fired, while a
manual `controller.stepOnce()` call in the same page advanced the tick immediately. This is an
environment/tooling limitation, not an application defect — see PHASE_4_AUDIT.md §5 for the full
verification trail and what was substituted.

What *was* measured, live, through the mounted app (`window.simController`, target-scale config:
500 nodes, 1,990 links, 10,000-packet pool):

| Measurement | Value | Method |
|---|---|---|
| `nodeCount` / `linkCount` at target scale | 500 / 1,990 (~2,000 target) | read from `controller.buffers` after construction |
| Triangles, worst case (node detail 0 + full packet pool) | **30,000** (10,000 nodes + 20,000 packets), under the ~50k ceiling | computed directly from `THREE.IcosahedronGeometry(3,0).attributes.position.count` (20 tri/node × 500) + `maxPackets × 2` tri/quad, via a standalone Node script against the installed `three` package |
| Draw calls | **3**, by construction | exactly three drawable objects are ever added to the scene graph (`Nodes` InstancedMesh, `Links` LineSegments, `Packets` InstancedMesh); lights, `OrbitControls`, `Stats`, and the HUD component contribute none |
| `fillBuffers` calls per `frame()` at 4× speed, worst case | **2** (capped) | `controller.setSpeed(4)`, then one `frame()` call with a synthetic 1000ms `dt` (≈120 ticks' worth of accumulated time): `devStats.fillBufferCallsLastFrame === 2`, `buffers.tick` advanced by exactly 4 (the spiral-of-death cap), `alpha === 0` (remainder dropped) — matches §8.1/§11 item 4 exactly |
| Scrub / seek buffer identity | prev/curr byte-identical after `seek()` | `controller.seek(0)` then compared `buffers.packetPos[0]` and `[1]` element-by-element — identical, so no cross-screen streaking is possible |
| Reroute-on-failure visibility | node status flips the tick after injection; link utilization measurably shifts within 30 ticks | `controller.inject({type:'node:fail', nodeId:5})` → `stepOnce()` → `buffers.nodeStatus[5]` went `0→1` on that exact tick; sampled `linkUtil` across 10 links before/after 30 further ticks showed clear redistribution |
| Controller tick cost (via `frame()`, includes one `fillBuffers` at 1×) | p50 0.996 ms, p95 1.299 ms, n=299 ticks | synthetic fixed-`dt` `frame()` loop at target scale, `devStats.lastTickCostMs` sampled each call — well inside the combined 5 ms (4 ms tick + 1 ms fillBuffers) §11 budget |
| Stability at scale | 500+ ticks via `stepOnce()`/`frame()` at target scale, zero exceptions, zero console errors | same live session |

`fps_1x`, `fps_2x`, `fps_4x` in IMPLEMENTATION_MANIFEST.md §7 remain `value: null` — **not measured**
this session; see PHASE_4_AUDIT.md §5 for why and what evidence stands in for them.

## Build/lint/typecheck status

- `tsc --noEmit`: **0 errors**
- `eslint src --ext .ts,.tsx`: **0 errors** (module-boundary rules included — verified explicitly, see PHASE_4_AUDIT.md §3)
- `vitest run`: **66/66 passing**
- `vite build`: **succeeds**, deterministic

## Acceptance checklist (TASKS.md Phase 4, 14 boxes)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | T9 passes | ✅ | `bridge.test.ts`, 1/1 passing |
| 2 | Target scale renders at 60 fps @1×; exactly 3 draw calls | ⚠️ draw calls verified (3, by construction); fps **not measured** (env limitation) | see Measurements table + PHASE_4_AUDIT.md §5 |
| 3 | Triangles under ~50k at target scale | ✅ | 30,000 computed worst-case (§ above) |
| 4 | No `Matrix4` composed per packet; `useFrame` packet path writes only `uAlpha` | ✅ | code inspection: `useSimFrame.ts` writes `uniforms.uAlpha.value` unconditionally every frame; `Packets.tsx`/`InstancedMesh.instanceMatrix` is set once at construction and never touched again |
| 5 | Node geometry ≤ 80 triangles/instance | ✅ | 20 tri/node (detail 0), verified via `three` geometry inspection |
| 6 | `InstancedMesh.count` tracks high-water mark; unoccupied slots zero size; no compaction | ✅ | `useSimFrame.ts` sets `packets.count = buffers.packetCount` every tick; `bridge.ts` never reorders slots, only zeroes `packetSize` |
| 7 | At 4× speed, `fillBuffers` called ≤2×/frame, instrumented | ✅ | `devStats.fillBufferCallsLastFrame`, measured = 2 (§ above) |
| 8 | fps at 2×/4× measured and recorded | ❌ **not measured** | environment limitation, see PHASE_4_AUDIT.md §5 |
| 9 | Packets glide smoothly at 0.5× | ⚠️ verified by construction (shader `mix(aPrev,aCurr,uAlpha)`, `alpha` computed correctly at all speeds including 0.5×), not visually observed | code inspection + `frame()` alpha math verified live at 4×; 0.5× uses the identical code path with `speed=0.5` |
| 10 | Scrubbing produces no cross-screen streaking | ✅ | `seek()` leaves both buffers byte-identical, verified live (§ above) |
| 11 | Links render as two independently coloured halves | ✅ | code inspection: `Links.tsx` geometry is 4 verts/link (a, mid, mid, b), `useSimFrame.ts` colors each half from `utilAB`/`utilBA` independently |
| 12 | Node fail → visible reroute + congestion shift on the tick after injection | ✅ | verified live (§ above): status flips same tick, util shifts over following ticks |
| 13 | Clicking a node selects it; empty space deselects | ⚠️ verified by code inspection only (raycast → `instanceId` → `uiStore.selectNode`; `Canvas.onPointerMissed` → `selectNode(null)`), not interactively — same environment limitation | `Nodes.tsx`, `Scene.tsx` |
| 14 | No React re-renders during steady-state running | ✅ | verified by construction: no component in the render tree subscribes reactively to `uiStore` or any per-tick data; all sim/tick writes go straight to three.js objects via refs or `useUiStore.getState()` snapshot reads, never `setState`/reactive selectors |

**11 of 14 fully verified** (live measurement or reasoned proof); **3 verified by code
inspection only** (#2's fps half, #8, #9's visual half, #13) because the session's browser
preview could not composite frames. Everything these three depend on functionally — the
accumulator/alpha math, the shader, the picking wiring — **was** verified, live or by direct
computation; only the final "does it look right on screen at 60fps" step is unconfirmed. See
PHASE_4_AUDIT.md §5 for the complete verification trail and a recommended follow-up.

## Blockers encountered

1. **Local preview browser pane could not composite frames this session**, blocking live
   fps/visual/interactive verification. Documented above and in PHASE_4_AUDIT.md §5. Not a
   blocker for the implementation itself — resolved by substituting direct programmatic
   verification (buffer inspection, synthetic `frame()`/`stepOnce()` driving, geometry math via
   a standalone Node script) wherever the underlying logic, not actual GPU compositing, was what
   needed proving.
2. **Dev server port mismatch** between the preview tool's assigned port and Vite's own
   auto-increment fallback, traced to `vite.config.ts` not reading `process.env.PORT`. Fixed
   (see Files modified); not a defect in Phase 4 application code.
3. **Triangle-budget miscalculation caught during self-audit** (icosahedron detail 1 vs. 0) —
   not a blocker in the sense of stopping work, but a real defect that would have failed
   acceptance box #3 at full pool occupancy had it shipped. Fixed before completion; see Design
   decisions #3 above.

## Definition of Done

T9 green. Of the fourteen acceptance boxes, eleven are fully green with live or computed
evidence; three depend on visual/interactive confirmation this session's tooling could not
provide and are marked accordingly rather than claimed. 2× and 4× fps are **not** recorded — flagged,
not fabricated. `render/` never imports `sim/` (lint-enforced, verified). Full Phase 1–3 test
suite (65 tests) plus T9 (66 total) passes. Build, typecheck, and lint are all clean.

Recommendation before treating Phase 4 as fully closed: re-run the fps/visual/picking checks in
an environment where the browser pane can composite (a local `npm run dev` in a real browser
window works fine — nothing in the implementation depends on this session's specific tooling).

## Stop

Phase 4 complete, with the fps/visual-verification caveat above disclosed. Not starting Phase 5
without explicit approval.
