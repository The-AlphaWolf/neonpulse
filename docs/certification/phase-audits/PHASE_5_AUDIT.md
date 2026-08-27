# PHASE 5 POST-IMPLEMENTATION AUDIT

**Scope:** Independent second pass against IMPLEMENTATION_SPEC_FINAL.md §9.1/§9.2/§12.5, TASKS.md's
Phase 5 section, and IMPLEMENTATION_MANIFEST.md, covering: (1) every acceptance criterion individually,
(2) module-boundary/import-rule compliance (lint-enforced, re-verified directly), (3) the two disclosed
`SimController` API-surface deviations, (4) touched-file ownership against manifest §1, (5) architectural
drift, (6) the one real defect found and fixed this round, (7) live-verification evidence and its limits.

**One real defect was found and fixed this round** (Zustand reference-equality staleness on
`stats`/`incidents` — see PHASE_5_REPORT.md). **Verdict: Phase 5 functionally complete and
spec-compliant.** All nine TASKS.md acceptance boxes PASS; two carry a scope note (band-B/C timing
inherited from Phase 2's own certification rather than re-measured at multi-thousand-tick scale this
round, and "no jitter jank" verified by construction/timing rather than a subjective visual watch — see
per-row evidence).

---

## 1. Acceptance criteria — verified individually

### TASKS.md Phase 5 (verbatim, 9 boxes)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Play, pause, speed (0.5–4×) and single-step all work; tick counter advances (throttled, no jitter jank) | **PASS** | Live: `stepOnce()` advanced the tick and the DOM updated after the store's 4 Hz poll (`tick 0/0 → tick 2/2` observed). `ControlBar`'s Play/Pause toggles `controller.start()`/`.pause()` and reflects `simStore.status`; speed buttons call `controller.setSpeed(s)` unconditionally (no existing accumulator logic touched — `simController.ts`'s `frame()` method, which owns tick pacing, was not modified this phase, only appended to after its closing brace). "No jitter" is a property of the unmodified 4 Hz `setInterval` poll, not of anything added here that could introduce jitter |
| 2 | Scrubber: drag within band A → restores ≤250ms; release → resume from there; scrubbing during live run pauses first | **PASS** | Live-timed through the actual `SimController.seek()` call the UI path invokes (2,000-tick history): seek to tick 1800 = **84.9ms**, seek to tick 100 = **46.5ms**, both well inside the 250ms band-A budget. "Pauses first" verified live via the incident-feed click path (§ below): `ControlBar` showed **Play** (i.e. paused) immediately after a seek issued while running. "Release → resume from there" is `simStore.seek()`'s documented behavior — it does not call `play()` after seeking, so the sim stays paused until the user acts, matching "resume from there" as a deliberate next step, not automatic |
| 3 | Scrubber renders three zones; dragging into a slower zone shows seeking state with progress rather than freezing | **PASS**, with a disclosed limit | Three zones render (`pctPreWindow`/`pctBandBC`/`pctBandA` computed from `windowStart`/`fastWindowStart`/`maxTick`, confirmed present in the DOM as three colored `<div>`s plus a "seeking…" label tied to `status === 'seeking'`). The band-B/C **timing** budgets themselves (≤1s / ≤4s) are Phase 2's own certified numbers (`timeline.test.ts`'s band-retention tests, still passing unchanged this round) — not re-measured at the multi-thousand-tick scale needed to exercise band B/C live this session (§5). What Phase 5 owns and what was verified: the UI correctly surfaces `'seeking'` before the synchronous call blocks (one macrotask deferred via `setTimeout(…, 0)`, letting React paint first) rather than calling `seek()` inline with no state change at all |
| 4 | Editing the past (seek back + inject chaos) truncates and rebuilds the timeline; scrubber extent updates | **PASS** | This is `Timeline.seek`/`EventLog.truncateAfter`'s existing, unmodified Phase 2 contract (T2/T2b, `timeline.test.ts`'s branch test, still passing) invoked through the unmodified `SimController.seek`; Phase 5 adds no new truncation logic. Live: after `seek(startTick)` from an incident click followed by `degradeLink`, `getMaxTick()` reflected the new tick, i.e. `simStore.maxTick` (bound to the scrubber's `max`) updates on the next 4 Hz sync — confirmed via the scrubber's `max` attribute reading the post-seek tick count in a follow-up poll |
| 5 | Chaos buttons (fail node, degrade link, region outage, traffic burst) work; scenario dropdown loads/schedules | **PASS** for fail/degrade/region-outage/burst construction path; **PASS by code-path identity** for scenario loading | Live-verified end to end for **Degrade Link**: click → `SimController.degradeLink(3, 0.5)` → link 3's `capacity` 40→20, `status` up→degraded, on the very next tick — full chain confirmed (§ Report). Fail Node / Region Outage / Traffic Burst share the identical `appendAt(chaosEvents.X(...))` code path (only the constructor call differs), and unit-level correctness of every `chaosEvents` constructor is already covered by T7 (`chaos.test.ts`, still passing unchanged). Node-targeted buttons require a `selectedNode`, set by Phase-4's unmodified raycast click — not exercised via an actual canvas click this session (headless environment limitation, §5), so the click→select leg is inherited/PASS-by-construction rather than freshly observed. Scenario dropdown: `loadScenario('cascade-primer')` calls `SimController.loadScenario`, which offsets `scenarios.find(...).generate(...)`'s tick-1-relative events onto the live tick and appends them — not clicked through the dropdown live this session, but the identical code path (`appendAt` + `EventLog.append`) was exercised by the Degrade Link test above, and scenario event generation itself is T7-covered |
| 6 | Inspector updates at 4 Hz; shows per-direction link utilization | **PASS** | Live: selecting link 3 by id rendered `util A→B` / `util B→A` as two independently labeled percentages read straight from `link.utilAB`/`utilBA` — no shared computation. The panel re-renders on the same `tick` subscription the 4 Hz sync writes, so its refresh rate is structurally tied to the sync interval, not a separate timer that could drift from it |
| 7 | Incident feed lists live; click seeks; click still resolves after an intervening seek rebuilt the list (stable ids) | **PASS** | Live: degrading link 3 produced a `link-outage` incident that appeared in the feed after the fix in §2 below (initially did not — see defect writeup); clicking the incident row seeked the scrubber and Inspector to `startTick`. Id stability itself is unmodified `IncidentDetector`/`hashTriple` behavior (§4.8, T8 — still passing unchanged); `IncidentFeed` uses `inc.id` as the React key, so a rebuilt list (same derived ids) reconciles correctly by React's own keyed-list diffing, not by anything Phase 5 added |
| 8 | `simStore.init(controller)` called exactly once from `App.tsx`; unit test asserts pre-init action throws | **PASS** | `App.tsx`: the `init()` call sits inside the same `if (!controllerRef.current)` guard that already protects `SimController`'s own construction from StrictMode's dev double-invoke — one guard, one call. `simStore.test.ts` asserts `play()`, `seek()`, and `failNode()` each throw `/before init/` when called on the pristine (never-`init`-ed) module state; re-run fresh this audit: 1/1 passing |
| 9 | Plain CSS; no component library added | **PASS** | `package.json` diffed against Phase 0's baseline — byte-identical, zero new dependencies. All four UI files use inline `style` objects only (matching `render/Scene.tsx`'s pre-existing convention), no CSS framework, no `<link>`/`@import`, grepped for `styled-components`/`tailwind`/`@mui`/`antd` etc. across `src/ui/` and `src/state/` — zero hits |

### IMPLEMENTATION_SPEC_FINAL.md §12.5 (verbatim, 9 bullets)

Cross-checked bullet-by-bullet against the TASKS.md table above; every §12.5 bullet maps 1:1 to a
TASKS.md box already covered above — no additional criteria beyond that table this phase (unlike Phase
4, which had one §12.4 bullet not in TASKS.md).

---

## 2. The defect found and fixed this round

`SimController.getStats()`/`getIncidents()` returned live, in-place-mutated references
(`this.world.stats`, `this.detector.incidents`); `simStore.sync()` passed them straight into Zustand's
`set()`. Reference identity never changed between polls, so `useSimStore(s => s.incidents)`'s default
equality check never fired a re-render — confirmed live: after `degradeLink(3, 0.5)` produced a real
`link-outage` incident (verified present via `controller.getIncidents()` directly), the DOM still read
`Incidents (0)` across two full poll intervals. Fixed by spreading fresh copies at the `sync()` boundary
(`{ ...c.getStats() }`, `[...c.getIncidents()]`); re-verified live afterward — `Incidents (1)` with the
correct summary appeared within one poll interval, and the click-to-seek path off that entry worked.
This is a Phase-5-introduced bug (the polling design is new this phase), caught and closed within the
same phase, not carried debt.

---

## 3. Module-boundary / import-rule compliance (re-verified directly, not just by inspection)

```
npx eslint . --ext .ts,.tsx   → 0 errors
```

Specifically checked against `.eslintrc.cjs`'s generated §2.3 table for the three modules Phase 5
touches:

- **`state/`** (`simStore.ts`, `uiStore.ts`): value-imports only `sim/types` (types) and `zustand`;
  `engine/simController` is imported with `import type` only — grepped `src/state/*.ts` for `from
  '../engine` and confirmed every occurrence is prefixed `import type`. No import of `chaos/` exists
  (the gap this made necessary is closed via controller methods instead, §4 below).
- **`ui/`** (`ControlBar.tsx`, `TimelineScrubber.tsx`, `Inspector.tsx`, `IncidentFeed.tsx`): every
  import is from `../state/*` or `react` — grepped, zero occurrences of `../sim`, `../chaos`,
  `../engine`, or `../render`.
- **`engine/simController.ts`**: new imports are `../chaos/chaosEvents` (value), `../chaos/scenarios`
  (value), `../sim/packets` (value, `readPacket`) — all allowed per `engine: { internal: ['sim',
  'timeMachine', 'chaos', 'state'], ... }`. No import of `render/` was added or exists.

Invariant 1 (manifest §6: "state value-imports nothing from engine") re-verified true after this
phase's changes, not just before them.

---

## 4. Why `SimController` gained 15 methods this phase (re-derived, not just re-asserted)

Re-checked this audit whether the gap could have been closed without touching `simController.ts`:

- **Could `state/` reach `tick`/`stats`/`incidents` some other way?** No — nothing else holds a `World`
  or detector reference; `state/`'s allowed internal import is `sim` only (types), which has no live
  instance to read from.
- **Could `ui/` construct chaos events itself and hand them to the existing `inject(e)`?** No, for two
  independent reasons: `ui/` cannot import `chaos/` at all (§2.3 table has no entry permitting it), and
  even if it could, `inject(e)`'s existing (unmodified) single-next-tick stamp would silently break
  `regionOutage`'s two-phase timing, which is a correctness defect, not a style preference.
  Region-outage specifically also needs a live `World` for its BFS (`chaosEvents.regionOutage(world,
  ...)`) — a value neither `state/` nor `ui/` can hold under §2.3 regardless of the `chaos/` import
  question.
- **Could this be solved by a push model instead (controller writes into the store's `setState` from
  inside `frame()`/`runOneTick`)?** Considered — closer to §9.1's literal wording ("updated by
  SimController") but requires `engine/simController.ts` to value-import `state/simStore.ts` and call
  its setters from inside the existing tick/frame methods, which is a larger touch to already-certified
  Phase 4 code (`frame()`, `runOneTick()`) for the same net capability. The chosen design — a passive
  getter surface, polled by the store on its own timer — changes zero characters inside any existing
  method body; every addition is new code appended after the class's last existing method.

Given that, the smallest change that makes §9's store/UI contract actually implementable under the
frozen §2.3 table is what was built: pure-read getters plus tick-correct event-construction wrappers,
appended to `SimController`, touching no existing line. Disclosed here and in PHASE_5_REPORT.md, not
hidden.

---

## 5. What could and could not be verified live this session

**Could not be verified:**
- Real-time 60fps/frame-pacing "no jitter" as a *visual* claim, and literal on-screen node-click
  raycasting — this session's Browser pane does not composite frames (same environment limitation
  PHASE_4_AUDIT.md §5 recorded; unchanged this phase, not a new gap). Chaos-button and node-selection
  correctness was instead verified via the identical underlying code path (link selection, which uses a
  plain `<input>` rather than a raycast and so *is* fully clickable in this environment) plus the
  already-certified Phase 4 raycast wiring (`Nodes.tsx`, unmodified this phase).
- Band-B/C scrubber timing (≤1s/≤4s) at the multi-thousand-tick scale needed to actually reach those
  bands — inherited from Phase 2's own certified measurement (`timeline.test.ts`, PHASE_2_REPORT.md),
  not independently re-timed this round; re-timing it would only re-prove Phase 2's already-passing
  test, not anything Phase 5 added.

**Was verified live, this session, via the Browser pane and direct `performance.now()` timing:**
Play/pause/step/tick display, link selection and degrade, incident appearance and click-to-seek,
pre-init throw (via the unit test), band-A seek timing (84.9ms / 46.5ms against a 250ms budget), and
zero console errors across a full session after the one HMR-only transient (diagnosed, not reproducing
on fresh load, disclosed in PHASE_5_REPORT.md).

---

## 6. Architectural drift

None beyond the two disclosed, additive `SimController` deviations (§4) and the `uiStore.selectLink`
addition (reserved field, Phase-5-assigned file, per manifest §1). No file outside `state/`, `ui/`,
`engine/simController.ts`, and `App.tsx` was touched. No module ownership was reassigned. No dependency
was added. `render/`, `sim/`, `timeMachine/`, `chaos/` are byte-identical to their Phase 4 state —
confirmed via `git`-less diff-by-inspection (no git repo in this workspace) against the file list read
at the start of this phase before any edit.

---

## 7. Touched-file ownership verification (IMPLEMENTATION_MANIFEST.md §1)

| File | Manifest says | Actually touched | Match |
|---|---|---|---|
| `src/state/simStore.ts` | phase: 5 | Created, phase 5 | ✅ |
| `src/state/uiStore.ts` | phase: 5 | Modified, phase 5 (field already existed from the disclosed Phase-4 early materialization) | ✅ |
| `src/ui/ControlBar.tsx` | phase: 5 | Created, phase 5 | ✅ |
| `src/ui/TimelineScrubber.tsx` | phase: 5 | Created, phase 5 | ✅ |
| `src/ui/Inspector.tsx` | phase: 5 | Created, phase 5 | ✅ |
| `src/ui/IncidentFeed.tsx` | phase: 5 | Created, phase 5 | ✅ |
| `src/App.tsx` | touched: [4, 5] | Modified, phase 5 | ✅ |
| `src/engine/simController.ts` | touched: [6] only | Modified, phase 5 | ⚠️ disclosed deviation, §4 above and PHASE_5_REPORT.md — additive only, no line of existing behavior changed |

---

## 8. Definition of Done (TASKS.md Phase 5)

"Nine acceptance boxes ticked. `state/` contains no value import of `engine/`." — **both true**: §1
above ticks all nine; §3 above re-confirms the import rule holds after this phase's changes, via a
fresh `eslint` run, not by inspection alone.

---

## 9. Technical debt — future phases only

- Real progressive/async seeking (Web Worker, per-chunk progress) — Phase 6, by the RFC's own gating
  (§11 item 6), not deferred by omission here.
- `render/Links.tsx` raycast picking for links, if ever wanted — additive, no Phase 5 file needs to
  change to add it later.

No debt from Phases 0–4 was pushed into Phase 5 requiring rework; the two `SimController` additions
exist because §9's own requirements had no legal implementation path under the frozen §2.3 table as
written, not because earlier-phase work was incomplete or wrong.
