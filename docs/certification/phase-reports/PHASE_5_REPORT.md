# PHASE 5 REPORT — UI and State

**Status:** Complete. Awaiting approval to start Phase 6.

## Summary

Implemented `state/simStore.ts` (new), the four UI panels (`ui/ControlBar.tsx`, `ui/TimelineScrubber.tsx`,
`ui/Inspector.tsx`, `ui/IncidentFeed.tsx`, all new), the required `selectLink` addition to
`state/uiStore.ts`, and wired everything into `App.tsx` per IMPLEMENTATION_SPEC_FINAL.md §9 and §12.5
and TASKS.md's Phase 5 task list. `SimController` (`engine/simController.ts`) gained a block of
additive-only read/write helper methods — no existing method's signature or behavior changed. Full
existing suite (66 Phase 0–4 tests) still passes unchanged; one new store test added; 67 total.

## Startup validation performed

Before writing any code:

1. Read TASKS.md Phase 5 section, IMPLEMENTATION_SPEC_FINAL.md §9 (State Management) and §12.5
   (Phase 5), §8.3 (Interaction), IMPLEMENTATION_MANIFEST.md in full, PHASE_4_REPORT.md, PHASE_4_AUDIT.md,
   PHASE_4_CERTIFICATION.md.
2. Verified the repository tree against IMPLEMENTATION_MANIFEST.md §1 — every Phase 0–4 file present
   (including the Phase-4-early `state/uiStore.ts`), no Phase 5 file existed yet.
3. Read `engine/simController.ts`, `sim/types.ts`, `timeMachine/timeline.ts`, `timeMachine/snapshots.ts`,
   `chaos/incidents.ts`, `chaos/chaosEvents.ts`, `chaos/scenarios.ts`, `engine/bridge.ts`, `render/Scene.tsx`,
   `render/Nodes.tsx` in full to establish what the controller actually exposes and what the render layer
   already wires, rather than assuming the manifest's interface listing was exhaustive.
4. Ran baseline `tsc --noEmit`, `eslint`, and `vitest run` before any change: zero errors, 66/66 tests
   passing. Baseline was clean — no blockers, proceeded.

## Files created (IMPLEMENTATION_MANIFEST.md §1, phase: 5)

| File | Lines | Purpose |
|---|---|---|
| `src/state/simStore.ts` | 141 | `SimStore` — controller-driven, 4 Hz polled sync (§9.1) |
| `src/state/simStore.test.ts` | 12 | Required test: action before `init` throws |
| `src/ui/ControlBar.tsx` | 103 | Play/pause/speed/step, chaos buttons, scenario dropdown |
| `src/ui/TimelineScrubber.tsx` | 87 | Three-zone scrubber, 10 Hz throttled/coalesced seek |
| `src/ui/Inspector.tsx` | 82 | Node/link/packet detail, 4 Hz live |
| `src/ui/IncidentFeed.tsx` | 40 | Live incident list, click-to-seek |

## Files modified

| File | Change | Why |
|---|---|---|
| `src/engine/simController.ts` | Added 15 methods after `runOneTick` (imports: `chaosEvents`, `scenarios`, `readPacket`, plus types). No existing method touched. | See "Documented deviations" below — required for §9's store/UI contract to be satisfiable at all under the frozen §2.3 import table. |
| `src/state/uiStore.ts` | Added `selectLink(id: LinkId \| null): void` action and its field wiring (the `selectedLink` field already existed, reserved since Phase 4). | RFC §9.1 shape already reserved this field; Phase 5 is where the manifest assigns the file and where link selection becomes needed (§12.5's chaos-button/Inspector requirements). |
| `src/App.tsx` | Added `useSimStore.getState().init(controllerRef.current)` inside the existing StrictMode-safe construction guard, before `.start()`; rendered the four new panels alongside `<Scene>`. | §9.2 rule 0: init before any panel renders, called exactly once. |

## Dependencies added

None. `package.json` unchanged. Everything used (`zustand` `create`, plain DOM form elements, inline
CSS) was already an allowed, installed dependency.

## Documented deviations (raised per the assignment's rule 5, before implementation)

Two gaps between IMPLEMENTATION_SPEC_FINAL.md §9.1's literal interfaces and what building against
them actually requires, found while reading the controller and the `.eslintrc.cjs`-encoded §2.3 import
table before writing any code:

1. **`SimController`'s public surface (manifest §3 `controller` list: `start, pause, setSpeed, stepOnce,
   inject, seek, buffers, frame`) has no way to read `tick`, `stats`, `incidents`, `maxTick`,
   `windowStart`, or per-node/per-link/per-packet detail — yet §9.1 states `simStore` is "updated by
   SimController" and §9.2 rule 1 assigns exactly those fields to it, and §12.5's Inspector/IncidentFeed
   acceptance criteria need live node/link/packet detail.** The manifest's file-ownership table also
   marks `simController.ts` `touched: [6]` only — but the manifest's own preamble states it "indexes
   [the RFC] and adds nothing," so where the two disagree the RFC's §9 requirement (which manifest §3's
   method list predates) governs. Resolved by adding pure-read getters (`getStatus`, `getTick`,
   `getMaxTick`, `getWindowStart`, `getFastWindowStart`, `getStats`, `getIncidents`, `getNode`, `getLink`,
   `getPacketsAtNode`) — none mutate anything, none run on the tick path.

2. **Chaos actions and scenario loading need a live `World` (for `regionOutage`'s BFS, and to offset
   scenario-relative ticks onto the current tick), and `chaosEvents.ts`/`scenarios.ts` live in `chaos/`
   — but `.eslintrc.cjs`'s generated §2.3 table gives `state/` only `internal: ['sim']` (plus a
   type-only `engine`) and gives `ui/` only `internal: ['state']`. Neither module can import `chaos/` at
   all, and `state/` cannot hold a `World` reference.** Additionally, the existing `inject(e)` method
   (§12.4, unchanged) unconditionally stamps `e.tick = world.tick + 1` on every event — correct for a
   single chaos button, but it would collapse `regionOutage`'s two-phase fail-now/recover-+100-ticks-later
   event pair onto the same tick, silently breaking the recovery delay. Resolved by adding controller
   methods that construct the right `chaosEvents`/`scenarios` calls internally and append each event at
   its own already-correct tick via a new private `appendAt` (bypassing `inject`'s single-next-tick
   stamp, never changing `inject` itself): `failNode`, `recoverNode`, `degradeLink`, `regionOutageAt`,
   `trafficBurstAt`, `loadScenario`. `simStore` exposes matching thin wrapper actions
   (`failNode`, `recoverNode`, `degradeLink`, `regionOutage`, `trafficBurst`) beyond §9.1's literal
   8-action list, plus `inspectNode`/`inspectLink`/`inspectPacketsAtNode` pull-accessors the Inspector
   polls each render, and a `fastWindowStart`/`nodeCount`/`linkCount` field beyond §9.1's literal state
   shape (TASKS.md's own Phase 5 task 4 requires `fastWindowStart()` for the scrubber's three zones;
   `nodeCount`/`linkCount` are static fields already public on `controller.buffers`, just surfaced
   through the store so `ui/` — which per §2.3 cannot import `engine/` at all — can size the link-id
   input).

Neither deviation redesigns architecture or reassigns module ownership: all new controller surface is
additive reads plus thin event-construction wrappers that funnel through the existing `EventLog`/
`applyEvent` path unchanged; all new store surface is additive per the same "engine writes state, UI
only calls actions" ownership rule (§9.2) the RFC already states. Determinism and replay are untouched
— confirmed by T1/T2/T2b passing unchanged (§ below).

## A defect found and fixed during live verification

Manual browser verification (below) surfaced a real bug, not a spec gap: `SimController.getStats()` and
`getIncidents()` originally returned the controller's live, in-place-mutated `World.stats` object and
`IncidentDetector.incidents` array by reference. `simStore`'s 4 Hz `sync()` passed those same references
straight into Zustand's `set()`. Because the underlying objects are mutated in place (push, not
reassignment) rather than replaced, the reference identity never changes between syncs, so Zustand's
per-selector equality check saw "no change" on every poll and `IncidentFeed` (subscribed via
`useSimStore(s => s.incidents)`) never re-rendered when a new incident opened, even though the
underlying data had changed. Fixed in `simStore.ts`'s `sync()` by spreading fresh copies
(`{ ...c.getStats() }`, `[...c.getIncidents()]`) at the sync boundary — cheap (4 Hz, off the tick path)
and correct. Verified fixed live (see below).

## Live verification (Browser pane, `npm run dev`)

1. Loaded the app: `ControlBar`, `TimelineScrubber`, `Inspector`, `IncidentFeed` all render, zero
   console errors, `tick 0 / 0` shown at rest.
2. `stepOnce()` via the controller directly and via the store's 4 Hz poll: tick counter advanced and
   was reflected in the DOM after the poll interval, confirming the sync loop works end to end.
3. Selected link 3 by id in the Inspector's link input → Inspector rendered its status/capacity/latency/
   utilization. Clicked **Degrade Link** → link 3's `capacity` halved (40 → 20) and `status` flipped to
   `degraded` on the next tick, confirming the full chain: UI button → `uiStore.selectedLink` →
   `simStore.degradeLink` → `SimController.degradeLink` → `chaosEvents.linkDegrade` → `EventLog.append`
   → applied at tick step 0.
4. Confirmed the resulting `link-outage` incident appeared live in `IncidentFeed` (after the fix above),
   with the correct `startTick`, `kind`, and `summary`.
5. Clicked the incident row → `TimelineScrubber` and `Inspector` both updated to the incident's
   `startTick`; `ControlBar`'s Play/Pause button flipped to **Play**, confirming "scrubbing during a
   live run pauses first" — the store auto-paused before seeking, matching TASKS.md's acceptance
   criterion, and stayed paused after the seek completed ("release resumes from there" is then a
   deliberate user action, not automatic).
6. No console errors on any interaction in the current (post-fix, fresh page load) session. One
   transient error was observed and diagnosed as a dev-only HMR artifact — see Risks below — not a
   defect in the shipped code, confirmed by a fresh full reload showing none of the subsequent
   interactions failing.

## Verification run (fresh, after all changes)

```
npx tsc --noEmit          → 0 errors
npx eslint . --ext .ts,.tsx → 0 errors (import-boundary rules re-verified passing for state/, ui/, engine/)
npx vitest run             → 9 files, 67 tests passing (66 existing + 1 new)
npm run build               → succeeds (tsc --noEmit && vite build); pre-existing >500kB chunk-size
                               warning only, not new, not an error
```

## Risks and known limitations (disclosed, not silently accepted)

- **Seeking is still fully synchronous main-thread work**, as TASKS.md's own Phase 5 Risks section
  states it will be "until Phase 6." `simStore.seek()` sets `status: 'seeking'` and defers the actual
  `controller.seek()` call by one macrotask (`setTimeout(…, 0)`) so React gets one paint of the
  `'seeking'` state before the block — a real (if small) improvement over freezing with no state change
  at all, but not real progress reporting; a band-C seek (~4s per TASKS.md's acceptance target) will
  still visibly hang the tab for that duration. This is the explicitly-scoped-out-of-Phase-5 behavior,
  not a regression.
- **Dev-mode HMR and this module-singleton pattern don't mix.** `simStore.ts` keeps `controllerRef`/
  `syncTimer` as module-scope `let` bindings (matching `App.tsx`'s existing `SimController`
  singleton-via-`useRef` pattern, per §9.1: "the `World` object is not in any store... owned by
  `SimController`"). Editing `simStore.ts` while a dev session is live can make Vite's HMR re-execute
  the module with a fresh, uninitialized `controllerRef` while React Fast Refresh preserves the
  component tree (and its `useRef`-held controller instance) — so `App.tsx`'s "construct once" guard
  skips re-calling `init()`, and the new store instance never gets initialized. This was the source of
  the one console error seen during development (self-diagnosed, confirmed non-reproducing after a
  fresh full page load, listed here for completeness rather than treated as a shipped defect — it
  cannot occur in a production build, which has no HMR).
- **Link selection has no raycast picking** — `render/Links.tsx` is Phase-4-owned and explicitly not in
  Phase 5's touched-file set (manifest §1), so a link is chosen by typing its id into the Inspector
  rather than clicking it in the scene. Functionally satisfies "degrade selected link"; a future phase
  could add link raycasting without changing any Phase 5 file's public shape.
- **Scenario names are duplicated as string literals** in `ui/ControlBar.tsx` rather than imported from
  `chaos/scenarios.ts`'s `Scenario['name']` union, because `ui/` cannot import `chaos/` at all (§2.3).
  Three short literals; not worth a shared-constant mechanism across a boundary the RFC itself closes.

## Technical debt for future phases only

- Real async/progressive seeking (with actual per-chunk progress, off the main thread) is Phase 6
  Web-Worker territory per TASKS.md's own phasing — not deferred by omission, deferred by design.
- Link raycast picking in `render/Links.tsx`, if ever wanted, is additive and out of Phase 5's scope.

No debt was pushed onto Phase 5 from earlier phases requiring rework here beyond the two documented,
additive `SimController` deviations above.
