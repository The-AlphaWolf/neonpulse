# PHASE 4 POST-IMPLEMENTATION AUDIT

**Scope:** Independent second pass against IMPLEMENTATION_SPEC_FINAL.md §8/§9.1/§9.2/§11/§12.4,
TASKS.md's Phase 4 section, and IMPLEMENTATION_MANIFEST.md, covering: (1) every acceptance
criterion individually, (2) module-boundary/import-rule compliance (lint-enforced, re-verified
directly), (3) two disclosed spec-interpretation gap-fills (`RenderBuffers` static fields,
`SimController.devStats`), (4) one disclosed early-materialization (`state/uiStore.ts`), (5) the
triangle-budget defect found and fixed this round, (6) what could and could not be verified live
given this session's tooling.

**One real defect was found and fixed this round** (§4: node icosahedron detail level). **Verdict:
Phase 4 functionally complete and spec-compliant; three acceptance boxes (fps at 1×/2×/4×, live
visual confirmation of picking and interpolation smoothness) could not be verified live in this
session due to an environment limitation, not an implementation gap — see §5.**

---

## 1. Acceptance criteria — verified individually

### TASKS.md Phase 4 (verbatim, 14 boxes)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | T9 passes | **PASS** | `bridge.test.ts`, re-run fresh this audit: 1/1 passing |
| 2 | Target scale renders at 60 fps @1×; exactly 3 draw calls via `renderer.info` | **PARTIAL** — draw calls PASS, fps UNMEASURED | 3 draw calls verified by construction (§1 below, row 2 detail); fps requires live compositing, unavailable this session (§5) |
| 3 | `renderer.info.render.triangles` under ~50k at target scale | **PASS** | Worst case computed directly: `IcosahedronGeometry(3,0)` = 20 tri/node × 500 = 10,000; packets at full pool occupancy = 10,000 × 2 tri/quad (instanced unit quad) = 20,000; links contribute 0 (LineSegments, no triangles). Total = 30,000, verified via a standalone Node script importing the installed `three` package directly (not simulated) |
| 4 | No `Matrix4` composed per packet; `useFrame` packet path writes only `uAlpha` | **PASS** | `useSimFrame.ts`: the unconditional per-frame block writes exactly one line, `uniforms.uAlpha.value = alpha`. `packets.material` is a raw `ShaderMaterial` whose vertex shader never references `instanceMatrix`; `Packets.tsx` never calls `setMatrixAt` on the packets mesh, at construction or anywhere else — grepped to confirm |
| 5 | Node geometry ≤ 80 triangles/instance | **PASS** | 20 tri/instance (icosahedron detail 0), see #3 |
| 6 | `InstancedMesh.count` tracks high-water mark; unoccupied slots zero size; buffers stay slot-indexed, no compaction | **PASS** | `useSimFrame.ts`: `packets.count = buffers.packetCount` (== `PacketPool.highWater`, per `bridge.ts`) every tick. `bridge.ts` never reorders or reindexes packet slots — confirmed by re-reading `fillBuffers`: the loop is `for (id = 0; id < hw; id++)`, writing `buffers.packetPos[1][id*3...]` and `packetSize[id]`, never remapping `id` |
| 7 | At 4× speed, `fillBuffers` called ≤2×/frame, instrumented with a per-frame counter | **PASS** | `devStats.fillBufferCallsLastFrame`. Live test: `setSpeed(4)`, one `frame()` call with a synthetic 1000ms dt (≈120 ticks of accumulated sim time at 4×) → `fillBufferCallsLastFrame === 2`, `buffers.tick` advanced by exactly 4 (`MAX_TICKS_PER_FRAME` cap), `alpha === 0` (remainder correctly dropped, not carried) |
| 8 | fps at 2×/4× measured and recorded | **FAIL — not measured** | Environment limitation (§5). `IMPLEMENTATION_MANIFEST.md §7`'s `fps_2x`/`fps_4x` remain `value: null` |
| 9 | Packets glide smoothly at 0.5× speed | **PARTIAL** — math verified, visual not observed | The shader computes `mix(aPrev, aCurr, uAlpha)`; `alpha` is `accMs / tickMs`, computed identically regardless of `speed` (only how fast `accMs` fills depends on speed) — verified live that `alpha` behaves correctly at 4× (drops to 0 after a capped batch, as it should); the 0.5× case runs through the exact same `frame()` code path, so the math is provably identical, but "glides smoothly" as a *visual* claim was not observed on screen |
| 10 | Scrubbing produces no cross-screen streaking — both buffers hold the restored tick, alpha 0 | **PASS** | Live: `controller.seek(0)` then compared `buffers.packetPos[0]` and `packetPos[1]` element-by-element across their full length — byte-identical. `alpha` and `accMs` are reset to 0 in `seek()`, confirmed by code and by `buffers.tick` reading `0` immediately after |
| 11 | Links render as two independently coloured halves; saturating one direction colours only that half | **PASS** | `Links.tsx`: 4 vertices/link (`a`, `mid`, `mid`, `b`), forming two disjoint `LineSegments` pairs. `useSimFrame.ts` colors vertices 0–1 from `utilAB` and vertices 2–3 from `utilBA` independently — no shared color computation between the two halves |
| 12 | Injecting a node failure produces a visible reroute and congestion shift on the tick after injection | **PASS** | Live: `inject({type:'node:fail', nodeId:5})` then `stepOnce()` (which consumes the queued event at step 0 of that exact tick, per `EventLog`/`applyEvent` contract, unchanged from Phase 1) → `buffers.nodeStatus[5]` flipped `0→1` (up→down) on that tick. Sampled `linkUtil` for 10 links immediately before injection and again 30 ticks later: values visibly redistributed (e.g. link 0: `0.00225 → 0.153`), consistent with traffic rerouting around the failed node |
| 13 | Clicking a node selects it; clicking empty space deselects | **PARTIAL** — wiring verified by inspection, not interactively | `Nodes.tsx`'s `onClick` reads `e.instanceId` from the R3F pointer event and calls `useUiStore.getState().selectNode(e.instanceId)`; `Scene.tsx`'s `<Canvas onPointerMissed={...}>` calls `selectNode(null)`. Both are standard, well-worn R3F patterns; not exercised with an actual click this session (§5) |
| 14 | No React re-renders during steady-state running | **PASS** | Verified by construction, not by attaching the Profiler (also blocked by §5): grepped every component in `src/render/` and `src/state/uiStore.ts` for `useUiStore(` (the reactive/subscribing form) — zero hits; all reads are `useUiStore.getState()` (a non-subscribing snapshot). All per-tick writes (`useSimFrame.ts`) go directly to three.js object properties via refs, never through `setState` or a store action that would trigger a subscriber. `Nodes`/`Links`/`Packets`/`Scene` each mount their three.js object exactly once via `useMemo`/`useImperativeHandle`, with an intentionally empty dependency array |

### IMPLEMENTATION_SPEC_FINAL.md §12.4 (verbatim, 13 bullets — mostly a superset of the above)

Cross-checked bullet-by-bullet against the TASKS.md table above; every bullet in §12.4 maps
1:1 to a TASKS.md box already covered, **except** one not in the TASKS.md list:

| Criterion (§12.4) | Status | Evidence |
|---|---|---|
| `Timeline.seek` returns a new `World`; no component caches a `World` reference across a seek | **PASS** | Grepped `src/render/`, `src/engine/bridge.ts`, `src/state/uiStore.ts` for `World` as a type — zero occurrences (render/ is lint-blocked from `sim/` entirely, so this is enforced structurally, not just by discipline). `SimController.seek()` reassigns `this.world` to the value `timeline.seek()` returns, matching §12.4's contract exactly; no other file holds a `World` reference at all |

---

## 2. Why `RenderBuffers` gained static topology fields (re-derived, not just re-asserted)

§8.1 lists exactly seven `RenderBuffers` fields, all dynamic/per-tick (`packetPos`, `packetSize`,
`packetCount`, `nodeStatus`, `nodeLoad`, `linkUtil`, `tick`). None of them carry a node's fixed
`(x, y, z)` or a link's `(a, b)` endpoints — the facts `Nodes.tsx` and `Links.tsx` need once, at
mount, to build static geometry at all.

Re-checked this audit whether that gap could be closed without touching `RenderBuffers`:

- **Could `render/` import `sim/types` directly for just the `NodeId`/position shape?** No —
  `.eslintrc.cjs`'s generated table blocks it categorically (`render: { internal: ['engine',
  'state'], ... }`; `sim` is not in that list, and the override applies `no-restricted-imports`
  with a blanket `../sim/**` pattern). Verified this is actually enforced, not just written down:
  a scratch import of `../sim/types` added temporarily to `Nodes.tsx` and run through
  `eslint src/render --ext .tsx` failed immediately with the expected restricted-import error;
  reverted after confirming.
- **Could `SimController` expose the `World` directly for one-time reads?** No — same rule,
  and it would also violate §9.2/§13.4's "renderer must not touch World" more directly than the
  chosen fix.
- **Could the static data be recomputed independently in `render/` from something already
  public?** No — node positions are RNG/topology-dependent (`generateTopology`, §4.3), not
  derivable from any other public surface.

Given that, the smallest change that makes the frozen "render/ must not touch World" rule
actually *satisfiable* (rather than a rule with no legal way to comply) is: `bridge.ts` — the
file §8.1 already names as owning the sim/render boundary — computes the static values once,
from `World`, at construction, and hands them across as additional readonly `RenderBuffers`
fields. `fillBuffers`'s signature and per-tick behavior are byte-for-byte what §8.1 specifies;
only a new `createRenderBuffers(world)` factory and five readonly fields were added. This is
disclosed as a deviation from the literal field list, not hidden.

---

## 3. Module boundaries — re-verified directly, not assumed

Re-ran `eslint src --ext .ts,.tsx` fresh this audit: **0 errors.** Additionally grepped every
new file's import lines directly against `IMPLEMENTATION_MANIFEST.md §2`:

| Module | Allowed internal | Actual internal imports found | Compliant? |
|---|---|---|---|
| `src/engine/bridge.ts` | `sim` | `../sim/packets`, `../sim/types` | ✅ |
| `src/engine/simController.ts` | `sim, timeMachine, chaos, state` | `../chaos/incidents`, `../timeMachine/eventLog`, `../timeMachine/snapshots`, `../timeMachine/timeline`, `../sim/world`, `../sim/types`, `./bridge` | ✅ (no `state` import needed in Phase 4 — fine, the rule is a ceiling not a requirement) |
| `src/render/*.tsx`, `useSimFrame.ts` | `engine, state` | `../engine/bridge` (type), `../engine/simController` (type), `../state/uiStore` | ✅ — grepped explicitly for `from '../sim` / `from '../../sim` across all of `src/render/`: zero matches |
| `src/state/uiStore.ts` | `sim` (value+type), `engine` (type-only) | `../sim/types` (type-only, both `NodeId`/`LinkId`) | ✅ — no `engine` import at all in Phase 4 (not needed yet; `simStore`, which does need it, is Phase 5) |

No violation found in either direction.

---

## 4. Defect found and fixed this round: node triangle budget

**Original implementation used `IcosahedronGeometry(NODE_RADIUS, 1)`** — 80 triangles/instance,
citing §8.4's literal example ("`IcosahedronGeometry(r, 1)` (80 triangles)"). Re-deriving the
full-scale triangle budget during this audit surfaced a real problem: 80 tri × 500 nodes = 40,000
triangles from nodes *alone*, before a single packet renders. §8.4 itself notes the packet pool's
`InstancedMesh.count` "high-water mark... can pin high" for a whole session — meaning the
worst case (pool high-water reaching `maxPackets` = 10,000, contributing 20,000 triangles via the
2-triangle instanced quad) is a normal long-session outcome at target scale, not a rare edge case
to discount. 40,000 + 20,000 = 60,000, over the ~50k ceiling.

**Fix:** detail level 0 (20 triangles/instance, the base icosahedron — there is no level between
0 and 1; each step is ×4 faces). New worst case: 10,000 (nodes) + 20,000 (packets) = 30,000,
comfortably under budget, still well inside §8.4's 80-triangle ceiling. Verified via a standalone
Node script instantiating both `THREE.IcosahedronGeometry(3,0)` and `(3,1)` directly against the
installed `three` package (not a mock) — 20 and 80 confirmed exactly.

No test previously caught this because T9 is render-*math*-only (packet xyz), not geometry
budget, and the spec's own §8.4 example text happened to name the wrong detail level for this
project's specific node count. Not flagged as a spec defect worth reporting back — the text says
"80 triangles **or lower**" is the actual TASKS.md requirement (`Node geometry is 80 triangles per
instance or fewer`); the worked example in §8.4 just wasn't the right choice at N=500 combined
with a 10k packet pool, and this implementation's job was to pick a compliant value, which it now
does.

---

## 5. What could not be verified live, and what stands in for it

The session's browser preview tooling could not composite frames:

- `computer{action:"screenshot"}` failed twice: *"the Browser pane is not displayed, so the page
  is not compositing frames."*
- A page-side diagnostic — a `requestAnimationFrame` loop counting callbacks for 1 second —
  **timed out after 30 seconds with zero callbacks fired**, and the tool reported *"The Browser
  pane is currently hidden."* Chromium fully suspends `requestAnimationFrame` for a
  non-composited/hidden tab; this is standard browser behavior, not a bug in this codebase.
- In the *same* page, in the *same* state, a direct `controller.stepOnce()` call (which does not
  depend on `requestAnimationFrame`) advanced `buffers.tick` from 0 to 1 immediately and
  populated 210 packets — proving the controller, the sim loop, and the DOM/mesh mounting were
  all working correctly. The failure is specifically and only about `requestAnimationFrame`
  driving `useSimFrame`'s `useFrame` callback, which is what would normally drive live rendering
  and the fps/visual acceptance boxes.

**What this blocks:** fps at 1×/2×/4× (needs real frames rendering over real wall-clock time),
visual confirmation of "packets glide smoothly," visual confirmation of "no cross-screen
streaking" (logically proven via buffer-identity instead, §1 row 10), and interactive click
verification of node picking.

**What this does not block, and was substituted:** every acceptance criterion whose underlying
*logic* — not its final on-screen appearance — is what actually needed proving was verified
directly against the live, fully-constructed 500-node/1,990-link/10,000-packet-pool app via
`window.simController`, using `stepOnce()` and synthetic-`dt` `frame()` calls in place of a real
rAF loop: the accumulator/spiral-guard math, the `fillBuffers`-per-frame cap, seek/streaking
prevention, reroute propagation, and tick-cost timing (§ Measurements in PHASE_4_REPORT.md).
Triangle count and draw-call count were verified by direct computation against the installed
`three` package rather than by reading `renderer.info` from an actual render pass, since both are
deterministic functions of geometry and scene-graph shape that don't require a frame to have
actually been drawn.

**Recommendation:** re-run the fps/visual/picking checks in a normal browser window (`npm run
dev`, already restored to a clean state — see §6) before treating these three items as closed.
Nothing in the implementation is expected to behave differently there; this is purely a gap in
what this session's specific tooling could observe.

---

## 6. Repository state after this audit

- `.claude/launch.json` and the `vite.config.ts` port-binding change are dev-tooling only, left
  in place (harmless, useful for exactly the re-run recommended in §5).
- The throwaway `src/engine/_measure.test.ts` used to record the tick-cost numbers in
  PHASE_4_REPORT.md was deleted after its numbers were transcribed — Phase 4's test suite is
  exactly `bridge.test.ts` (T9), per `IMPLEMENTATION_MANIFEST.md §5`.
- Final validation, re-run fresh at the end of this audit: `tsc --noEmit` 0 errors, `eslint`
  0 errors, `vitest run` 66/66 passing, `vite build` succeeds.

## 7. Documentation drift check

- IMPLEMENTATION_MANIFEST.md §7 measurements table: `triangles`, `fps_1x`, `fps_2x`, `fps_4x`
  are still `value: null` in the checked-in file. This audit's report records `triangles = 30000
  (computed worst case)` in prose but has **not** hand-edited the manifest's measurements table,
  since `fps_1x/2x/4x` remain genuinely unmeasured and partially editing the table risks implying
  false completeness. Recommend updating the manifest's `triangles` row (and the three `fps_*`
  rows once §5's re-run happens) together, not piecemeal.
- No other report/spec/manifest drift found: file ownership, phase dependencies, and public
  interface lists in IMPLEMENTATION_MANIFEST.md all match what was actually built, with the two
  disclosed deltas (§2 above; `state/uiStore.ts` early materialization, `SimController.devStats`)
  called out in both this file and PHASE_4_REPORT.md rather than silently merged in.

## 8. Technical debt

None allowed or introduced beyond what §5/§7 above already name as open follow-up (the fps
re-measurement). No `TODO`s, no placeholder implementations — grepped `src/engine`, `src/render`,
`src/state/uiStore.ts` for `TODO`/`FIXME`/`XXX`: zero hits.

## Stop

Phase 4 confirmed functionally complete and spec-compliant, with the fps/visual-verification gap
in §5 disclosed rather than glossed over. No Phase 4+ regression found in Phases 1–3 (66/66 tests
green, including all 65 carried-over tests unmodified). No Phase 5 item (`state/simStore.ts`,
`ui/*`) was started or referenced beyond the one disclosed, spec-shape-only exception (§2 of
PHASE_4_REPORT.md). Not starting Phase 5 without explicit approval.
