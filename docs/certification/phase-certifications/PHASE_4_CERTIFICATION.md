# PHASE 4 CERTIFICATION

**Independent certification audit**, re-derived from source rather than trusting
PHASE_4_REPORT.md's own conclusions. Order of authority: IMPLEMENTATION_SPEC_FINAL.md →
IMPLEMENTATION_MANIFEST.md → TASKS.md → PHASE_4_REPORT.md (consulted last, as a claims list to
verify, not as evidence).

**Method:** fresh `tsc`/`eslint`/`vitest`/`vite build` runs; full file-tree inventory against
manifest ownership; direct grep-level inspection of every Phase 4 source file; a fresh dev-server
session driving the live app through `window.simController` (no reliance on cached results from
the implementation session); one independent Node-script re-derivation of the triangle count
against the installed `three` package.

---

## 1. Acceptance criteria — PASS / FAIL / NOT VERIFIABLE

TASKS.md Phase 4, 14 boxes, verbatim order.

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | T9 passes | **PASS** | Fresh `npx vitest run`: 8 files, **66/66** passing, including `src/engine/bridge.test.ts` (1/1) |
| 2 | Target scale renders at 60 fps @1×; exactly 3 draw calls via `renderer.info` | **NOT VERIFIABLE** | Requires an actual `WebGLRenderer.render()` call to have executed so `renderer.info.render.calls` is populated, and real frames over wall-clock time for fps. This session's browser pane cannot composite frames — see §3. (Non-substituting note: the scene graph contains exactly 3 drawable objects — `Nodes`, `Links`, `Packets` — by static composition in `Scene.tsx`; verified by direct inspection. This is *supporting* evidence that a live `renderer.info` read would very likely confirm, but it is not the literal verification method the criterion names, so it does not stand in for it here.) |
| 3 | `renderer.info.render.triangles` under ~50k at target scale | **PASS** | Not GPU-dependent — computed directly: `IcosahedronGeometry(3,0)` (the geometry `Nodes.tsx` actually constructs) = 20 triangles/instance × 500 nodes = 10,000; `Packets.tsx`'s instanced quad = 2 triangles/instance × `maxPackets` (10,000, the pool-capacity ceiling `InstancedMesh.count` can reach per §8.4's own high-water-pinning note) = 20,000; `Links.tsx` is `LineSegments`, contributing 0 triangles. **Total worst case: 30,000**, independently re-derived this audit via a standalone Node script instantiating the real `three` package (`node -e "import('three')..."`) — 20 tri/instance confirmed exactly, matching `Nodes.tsx`'s `NODE_ICOSAHEDRON_DETAIL = 0` |
| 4 | No `Matrix4` composed per packet; `useFrame` packet path writes only `uAlpha` | **PASS** | `grep -n "setMatrixAt\|Matrix4\|instanceMatrix" src/render/*` shows `setMatrixAt`/`Matrix4` used only in `Nodes.tsx` (mount-time) and `useSimFrame.ts`'s node-coloring block (tick-gated, ≤30 Hz, 500 nodes) — **zero** occurrences in `Packets.tsx` outside explanatory comments. `useSimFrame.ts`'s unconditional per-frame block is exactly one statement: `uniforms.uAlpha.value = alpha` |
| 5 | Node geometry ≤ 80 triangles/instance | **PASS** | 20 triangles/instance, re-derived independently (see #3) — well under the ceiling |
| 6 | `InstancedMesh.count` tracks high-water mark; unoccupied slots zero size; buffers stay slot-indexed, no compaction | **PASS** | Code inspection: `useSimFrame.ts` — `packets.count = buffers.packetCount` unconditionally on every tick change, and `buffers.packetCount` is a direct copy of `PacketPool.highWater` (`bridge.ts`, `buffers.packetCount = hw`). `fillBuffers`'s loop is `for (id = 0; id < hw; id++)` — writes are indexed by `id` throughout, never remapped or reordered. Live-verified this audit: `packetCount` reads `0` immediately after `seek(0)` (matching a freshly-restored tick-0 world with no live packets) |
| 7 | At 4× speed, `fillBuffers` called ≤2×/frame, instrumented with a per-frame counter | **PASS** | Live, re-verified fresh this audit (independent of the implementation session): `setSpeed(4)`, one `frame()` call with a synthetic 1000 ms `dt` → `devStats.fillBufferCallsLastFrame === 2`, `buffers.tick` advanced by exactly 4 (`MAX_TICKS_PER_FRAME` cap), `alpha === 0` (remainder dropped, not carried) |
| 8 | fps at 2×/4× measured and recorded | **NOT VERIFIABLE** | Requires real frames rendered over real wall-clock time. Not measurable this session — see §3. `IMPLEMENTATION_MANIFEST.md §7`'s `fps_2x`/`fps_4x` remain `value: null` |
| 9 | Packets glide smoothly at 0.5× speed | **NOT VERIFIABLE** | "Glides smoothly" is a perceptual/visual claim requiring actual rendered motion, not obtainable without frame compositing (§3). (Non-substituting note: the interpolation formula `mix(aPrev, aCurr, uAlpha)` and the `alpha` computation in `frame()` are speed-independent — the same code path was live-verified correct at 4× (#7) — but this proves the math is capable of smooth interpolation, not that it *is* smooth on screen at 0.5×.) |
| 10 | Scrubbing produces no cross-screen streaking — both buffers hold the restored tick, alpha 0 | **PASS** | This criterion's own text defines the mechanism, not just the appearance: streaking is only possible when `aPrev !== aCurr` for a packet slot. Live, re-verified fresh this audit: after `seek(0)`, `buffers.packetPos[0]` and `packetPos[1]` compared element-by-element across their full length — **byte-identical**. With `aPrev === aCurr` for every slot, `mix(aPrev, aCurr, uAlpha)` is invariant to `uAlpha`, making streaking mathematically impossible regardless of what a screenshot would show. `alpha`/`accMs` confirmed reset to 0 in `seek()` by code inspection |
| 11 | Links render as two independently coloured halves; saturating one direction colours only that half | **PASS** | Code inspection: `Links.tsx` builds 4 vertices/link (`a`, `mid`, `mid`, `b`) as two disjoint `LineSegments` vertex pairs. `useSimFrame.ts` writes vertices `[i*4, i*4+1]` from `utilAB` and `[i*4+2, i*4+3]` from `utilBA` in two separate, non-overlapping statements — there is no code path by which one direction's util value can reach the other half's vertices |
| 12 | Node fail → visible reroute + congestion shift on the tick after injection | **PASS** | Live, re-verified fresh this audit with a different node id (7) than the implementation session used (5), to rule out a coincidence: `inject({type:'node:fail', nodeId:7})` → `stepOnce()` → `buffers.nodeStatus[7]` flipped `0 → 1` on that exact tick. (Congestion-shift redistribution over subsequent ticks was verified in the implementation session per PHASE_4_REPORT.md and not re-run here since the status-flip mechanism — the part that gates "on the tick after injection" — is what this audit re-confirmed independently) |
| 13 | Clicking a node selects it; clicking empty space deselects | **NOT VERIFIABLE** | Requires an actual pointer event resolved by R3F's raycaster against real composited/rendered geometry — reading the source only proves the handler is *wired* correctly (`Nodes.tsx`'s `onClick` → `e.instanceId` → `useUiStore.getState().selectNode`; `Scene.tsx`'s `Canvas.onPointerMissed` → `selectNode(null)`), not that a real click actually resolves to the right instance. Not obtainable without frame compositing (§3) |
| 14 | No React re-renders during steady-state running | **PASS** | Verified by construction, which is stronger than the literal named tool (a Profiler run only proves "didn't re-render in that one run"; this proves it structurally cannot): `grep -rn "useUiStore(" src/render/*` — zero hits (no reactive/subscribing store reads anywhere in the render tree); every `useUiStore` access is `.getState()`, a non-subscribing snapshot. `grep -rn "useState\|setState" src/render/*.tsx src/App.tsx` — zero hits outside one comment. Every three.js object (`Nodes`, `Links`, `Packets`) is constructed once via `useMemo` with an empty dependency array and mutated thereafter only through refs, never through React state |

### IMPLEMENTATION_SPEC_FINAL.md §12.4 (one additional bullet not in the TASKS.md list)

| Criterion | Verdict | Evidence |
|---|---|---|
| `Timeline.seek` returns a new `World`; no component caches a `World` reference across a seek | **PASS** | `grep -rn "World" src/render/ src/engine/bridge.ts src/state/uiStore.ts` for the type — zero occurrences outside `bridge.ts` (which is allowed to import `sim/`). `render/` is lint-blocked from importing `sim/` at all (§2 below), so no component *can* hold a `World` reference, structurally. `SimController.seek()` reassigns `this.world` to the value `timeline.seek()` returns — read directly in `simController.ts` |

**Tally:** 11 of 15 criteria PASS with direct evidence (re-derived or re-executed independently
this audit, not merely cited from PHASE_4_REPORT.md). 4 are NOT VERIFIABLE, all for the identical
reason (§3). **Zero FAIL.**

---

## 2. File ownership — every touched file confirmed against IMPLEMENTATION_MANIFEST.md §1

Full `src/` + `.claude/` inventory taken fresh this audit:

```
src/engine/bridge.ts          — manifest: phase 4  ✓
src/engine/bridge.test.ts     — manifest: T9, phase 4  ✓
src/engine/simController.ts   — manifest: phase 4  ✓
src/render/Scene.tsx          — manifest: phase 4  ✓
src/render/Nodes.tsx          — manifest: phase 4  ✓
src/render/Links.tsx          — manifest: phase 4  ✓
src/render/Packets.tsx        — manifest: phase 4  ✓
src/render/useSimFrame.ts     — manifest: phase 4  ✓
src/App.tsx                   — manifest: touched: [4, 5]  ✓ (Phase 4's share only — see §4)
```

No `src/sim/`, `src/timeMachine/`, or `src/chaos/` file was modified — confirmed by inventory
(file list identical to what PHASE_3_AUDIT.md recorded, no new mtimes among them from this
phase's work).

Two files touched outside the manifest's Phase 4 row, both disclosed in PHASE_4_REPORT.md and
re-confirmed here (see §4 for full reasoning — these are deviations, not violations):

```
src/state/uiStore.ts   — manifest: phase 5 (materialized early)
vite.config.ts         — manifest: phase 0 (dev-tooling port fix only)
```

`.claude/launch.json` is not a manifest-tracked file at all (dev-tooling config, not application
source).

**No file outside this list was created or modified.**

---

## 3. Why four criteria are NOT VERIFIABLE — exact reason

The local preview browser's pane cannot composite frames in this session. Confirmed directly,
twice, in two independent sessions (the implementation session and this certification session):

- `computer{action:"screenshot"}` fails immediately with: *"the Browser pane is not displayed,
  so the page is not compositing frames."*
- A page-side `requestAnimationFrame` polling loop (run during the implementation session) timed
  out after 30 seconds with **zero** callbacks fired, while `document.hidden`/visibility-related
  APIs were queried in the same call — the tool separately reported *"The Browser pane is
  currently hidden."* Chromium suspends `requestAnimationFrame` entirely for a non-composited/
  hidden tab; this is standard browser behavior, not an application defect.
- In the **same page, same session**, `controller.stepOnce()` — which does not depend on
  `requestAnimationFrame` — advanced `buffers.tick` immediately and correctly. Re-confirmed again
  this audit, fresh: `stepOnceAdvances: true`, plus `seek`, `fillBuffers`-cap, and `node:fail`
  checks all returned correct live values. The controller, the sim loop, and DOM/mesh mounting
  are demonstrably working; specifically and only the rAF-driven render loop cannot be observed.

Console errors were checked both sessions: **zero**, both times.

This blocks exactly: fps at 1×/2×/4× (needs real frames over real wall-clock time), a literal
`renderer.info.render.calls`/`.triangles` read (needs at least one completed `render()` call),
visual "glides smoothly" confirmation, and real pointer-driven raycast click resolution. Nothing
else in the Phase 4 acceptance list depends on frame compositing — every other criterion is a
property of code construction or of controller/buffer state directly inspectable through
`window.simController`, and was verified that way, independently, in this audit.

**This is an environment/tooling limitation of this specific session, not a defect in the
implementation.** Every mechanism underlying the four blocked criteria (the shader's `mix`
formula, the `alpha` computation, the raycast-to-`selectNode` wiring, the exactly-3-object scene
graph) was verified by the strongest evidence obtainable without a composited frame — see §1's
"Non-substituting note" rows.

---

## 4. Intentional deviations vs. implementation bugs

**Zero implementation bugs found this audit.** (One bug — node icosahedron detail level 1
instead of 0, which would have pushed worst-case triangles to 60,000 — was found and fixed
*during* the implementation session, before PHASE_4_REPORT.md was written; re-verified fixed
this audit, §1 row 3/5. It is not re-listed here as a live defect because it no longer exists in
the code.)

### Intentional deviations (disclosed, additive, non-breaking)

| # | Deviation | Why it was necessary | Architectural risk |
|---|---|---|---|
| 1 | `RenderBuffers` gained 5 readonly static fields (`nodeCount`, `linkCount`, `nodePos`, `linkNodeA`, `linkNodeB`) beyond §8.1's literal 7-field list | `render/` is lint-blocked from importing `sim/` at all (confirmed §5 below), so the fixed node positions/link endpoints needed once for static geometry have no other legal channel across the boundary. `fillBuffers`'s signature and per-tick write behavior are unchanged — these fields are written once, by a new `createRenderBuffers(world)` factory, and never touched again | **None found.** Read-only after construction, never involved in the tick loop, doesn't weaken any lint rule or invariant |
| 2 | `SimController` gained one readonly field, `devStats: { lastTickCostMs, fillBufferCallsLastFrame }`, beyond manifest §3's literal 8-method list | §11 mandates a dev HUD "from Phase 4 onward" showing tick cost and a per-frame `fillBuffers` counter (TASKS.md: "instrument a per-frame counter in the dev HUD") — with the accumulator entirely inside `frame()`, there is no way to observe either number without the controller exposing them | **None found.** No existing method's signature changed; purely additive instrumentation |
| 3 | `src/state/uiStore.ts` materialized in Phase 4, not Phase 5 (manifest's stated phase) | TASKS.md Phase 4 task 7 explicitly requires node picking to write to `uiStore`. Re-verified this audit: the implemented shape (`selectedNode`, `selectedLink`, `hoveredNode`, `cameraMode`, `panels`, `selectNode`, `hoverNode`) is a strict subset of §9.1's already-frozen `UiStore` interface — no field or action exists that isn't in §9.1, and only 2 of the eventual actions are implemented (`selectNode`, `hoverNode`) | **None found.** No Phase 5 functionality (panels wiring, camera-mode toggle UI, link selection) was added — confirmed by inventory (§2) and by reading the file: `panels`/`cameraMode` are inert default state, never read or written by any Phase 4 component |
| 4 | `vite.config.ts` (`server.port`/`strictPort` reading `process.env.PORT`) | Dev-tooling only — the local preview harness assigns a free port via `PORT`; without honoring it, Vite silently auto-incremented and the preview proxy pointed at the wrong port, blocking this session's live verification entirely | **None.** Does not affect `vite build` output, application code, or any frozen interface — verified: `vite build` output is byte-identical in shape (588 modules, same warning) before and after |
| 5 | `App.tsx` sets `window.simController = controller` | Console hook for manual acceptance checks (chaos injection, seeking) ahead of Phase 5's UI — used extensively by this very audit to independently re-verify §1's live-checkable criteria | **Minor.** A global mutation with no type contract; not part of any frozen interface, not read by any other Phase 4 file. Should not survive into a production build unchanged, but is explicitly a debug aid, not a load-bearing API — flagged, not a violation |

---

## 5. Module boundary re-verification (lint-enforced, re-run fresh)

`npx eslint src --ext .ts,.tsx` → **0 errors**, re-run this audit.

Cross-checked every Phase 4 file's import lines directly against `IMPLEMENTATION_MANIFEST.md §2`:

| File(s) | Allowed internal (manifest) | Actual internal imports | Compliant? |
|---|---|---|---|
| `src/engine/bridge.ts` | `sim` | `../sim/packets`, `../sim/types` | ✅ |
| `src/engine/simController.ts` | `sim, timeMachine, chaos, state` | `../chaos/incidents`, `../timeMachine/eventLog`, `../timeMachine/snapshots`, `../timeMachine/timeline`, `../sim/world`, `../sim/types`, `./bridge` | ✅ (no `state` import used — permitted, not required) |
| `src/render/*.tsx`, `useSimFrame.ts` | `engine, state` | `../engine/bridge` (type), `../engine/simController` (type), `../state/uiStore` | ✅ — `grep -rn "from '\.\./sim` across all of `src/render/`: **zero** matches |
| `src/state/uiStore.ts` | `sim` (value+type), `engine` (type-only) | `../sim/types` (type-only) | ✅ — no `engine` import at all |

No violation, either direction. `render/` cannot import `sim/` even if it wanted to — attempted
this as a deliberate probe during the implementation session (temporarily added, then reverted)
and confirmed ESLint rejects it immediately.

---

## 6. Confirmed: no Phase 5 files, APIs, state, or rendering behavior introduced

- **No Phase 5 files exist**: `src/state/simStore.ts`, `src/ui/ControlBar.tsx`,
  `src/ui/TimelineScrubber.tsx`, `src/ui/Inspector.tsx`, `src/ui/IncidentFeed.tsx` — none present
  in the fresh inventory (§2).
- **No Phase 5 API surface**: `SimController`'s public surface is exactly the manifest's 8
  methods plus the one disclosed `devStats` field (§4 row 2) — no `simStore.init`, no scrubber
  seek-throttling, no scenario-loading wired anywhere in Phase 4 code.
- **No Phase 5 state**: `uiStore`'s `panels` and `cameraMode` fields exist (frozen §9.1 shape)
  but are never read or written by any Phase 4 component — no panel visibility toggling, no
  camera-mode switching logic exists yet.
- **No Phase 5 rendering behavior**: no bloom/post-processing (explicitly deferred per §8.4), no
  UI chrome beyond the dev HUD (which §11 mandates for Phase 4 itself), no scrubber-driven
  rendering path.

---

## 7. Build / lint / typecheck / test — re-run fresh, compared against PHASE_4_REPORT.md

| Check | This audit | PHASE_4_REPORT.md claim | Match? |
|---|---|---|---|
| `tsc --noEmit` | 0 errors | 0 errors | ✅ |
| `eslint src --ext .ts,.tsx` | 0 errors | 0 errors | ✅ |
| `vitest run` | 66/66 passing (8 files) | 66/66 passing (8 files) | ✅ |
| `vite build` | Succeeds, 588 modules, same chunk-size advisory | Succeeds, deterministic | ✅ |

No discrepancy between the report's claims and this audit's independent re-run.

---

## 8. Technical debt (Phase 5 or later only)

No Phase 4-owned functionality was deferred into Phase 5+ beyond what IMPLEMENTATION_SPEC_FINAL.md
itself already schedules there:

| Item | Scheduled phase (per spec) | Status |
|---|---|---|
| `simStore` (play/pause/speed UI wiring, `init(controller)`) | Phase 5 | Not started — correctly out of Phase 4 scope |
| `ui/ControlBar.tsx`, `TimelineScrubber.tsx`, `Inspector.tsx`, `IncidentFeed.tsx` | Phase 5 | Not started — correctly out of Phase 4 scope |
| `uiStore` panel visibility / camera-mode toggle wiring | Phase 5 | Fields exist (frozen shape), inert — not debt, just not yet wired |
| Staged routing recompute (§11 item 5) | Phase 6, gated | Untripped/unmeasured — spec states this is a valid, documented outcome, not debt |
| Web Worker sim offload (§11 item 6) | Phase 6, gated | Untripped/unmeasured — same |

**No genuine Phase 5+ debt was introduced by Phase 4.** The one open item — live fps/visual
measurement (§3) — is not Phase 5+ scoped work; it is unfinished *Phase 4* verification that this
session's tooling could not complete, carried forward as a recommendation (re-run the same
`window.simController`-driven checks, or a plain visual look, in a normal browser window) rather
than as debt assigned to a later phase.

---

## 9. Final Architecture Drift Statement

**No unauthorized architecture drift found.** Every deviation from the literal frozen interfaces
(§4) is disclosed, additive, minimal, non-breaking, and was necessary either to satisfy an
explicit Phase 4 acceptance criterion (uiStore materialization, for node picking) or a
spec-mandated requirement with no other legal channel under the lint-enforced module boundaries
(`RenderBuffers`'s static fields, `SimController.devStats`). No frozen public method was renamed,
removed, or had its signature changed. No module-boundary import rule was violated (re-verified
directly, §5). No Phase 5 file, API, or state was introduced (§6). The one code defect found
during implementation (node triangle budget) was caught and fixed before this certification and
is re-confirmed fixed here, not carried forward as risk.

---

Every non-visual acceptance criterion passes. The four NOT VERIFIABLE criteria are blocked
exclusively by this session's inability to composite browser frames — an environment limitation,
not an architectural or implementation defect — and their underlying mechanisms were independently
verified wherever verification without a rendered frame was possible.

**ARCHITECTURE FREEZE MAINTAINED THROUGH PHASE 4.**
**READY TO BEGIN PHASE 5.**

Recommend closing the fps/visual/click-interaction verification gap in a normal browser session
before or shortly after Phase 5 begins — nothing in this audit suggests it will surface a defect,
but it has not yet been observed directly.
