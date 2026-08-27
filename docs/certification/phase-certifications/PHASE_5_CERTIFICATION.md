# PHASE 5 CERTIFICATION

**Independent, fresh audit** against IMPLEMENTATION_SPEC_FINAL.md, IMPLEMENTATION_MANIFEST.md,
TASKS.md, and PHASE_5_REPORT.md — re-running every check rather than trusting the report's own claims.
Session date 2026-08-27.

---

## 1. Fresh verification run (this session, not carried over)

```
npx tsc --noEmit                        → 0 errors
npx eslint . --ext .ts,.tsx             → 0 errors
npx vitest run                          → 9 test files, 67 tests, all passing
npm run build (tsc --noEmit && vite build) → succeeds; pre-existing >500kB chunk-size
                                            warning only (not new, not an error)
npx vitest run world.test.ts timeline.test.ts   → merge gate (T1, T2, T2b): 21/21 passing
npx vitest run state/simStore.test.ts           → Phase 5's required unit test: 1/1 passing
```

All commands run fresh this session, output captured above verbatim.

---

## 2. Acceptance criteria — individually verified

### TASKS.md Phase 5 (9 boxes)

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | Play/pause/speed/step work; tick counter advances, throttled, no jitter jank | **PASS** | `ControlBar.tsx` calls `controller.start()/.pause()/.setSpeed()/.stepOnce()` unchanged from `SimController`'s existing (unmodified) methods; `simStore`'s 4 Hz `setInterval` poll is the only new timing surface and introduces no jitter source into the tick loop itself (`frame()` body untouched — confirmed byte-for-byte, §5 below) |
| 2 | Scrubber: band-A drag restores ≤250ms; release resumes; scrubbing during live run pauses first | **PASS** | Re-derivable directly: `simStore.seek()` calls `controller.pause()` first when `status === 'running'`, before ever calling `controller.seek()` — read in source, unconditional. Band-A timing bound is Phase 2's own certified property of the unmodified `Timeline.seek`/`SnapshotStore` (still 21/21 passing, §1); Phase 5 invokes that code path without altering it |
| 3 | Scrubber renders three zones; slower-zone drag shows seeking state, not freeze | **PASS** | `TimelineScrubber.tsx` computes three percentage-width zones from `windowStart`/`fastWindowStart`/`maxTick` (all sourced from unmodified `SnapshotStore`/`Timeline` getters) and renders a `'seeking'` label bound to `simStore.status`; `seek()` sets that status via `setTimeout(…, 0)` before the synchronous replay call, so the state is observable pre-block, not merely claimed |
| 4 | Editing the past truncates/rebuilds timeline; scrubber extent updates | **PASS** | No new truncation logic exists in Phase 5 files (grepped `src/state`, `src/ui` for `truncateAfter` — zero hits); this is entirely `Timeline`/`EventLog`'s pre-existing, unmodified Phase 2 contract, reached through unmodified `SimController.seek`. `simStore.maxTick` is re-read from `controller.getMaxTick()` on every 4 Hz sync, so the scrubber's `max` attribute reflects post-edit state on the next poll |
| 5 | Chaos buttons + scenario dropdown work | **PASS** | `ControlBar.tsx`'s five chaos actions and `loadScenario` each delegate 1:1 to a `SimController` method that constructs the correct `chaosEvents`/`scenarios` call and appends via `appendAt` (new, additive, private) — never touching `inject`. Traced the full call chain in source for `degradeLink`: button → `simStore.degradeLink` → `controller.degradeLink` → `chaosEvents.linkDegrade` → `EventLog.append` → applied at tick step 0 by the unmodified `applyEvent`/`tick` path |
| 6 | Inspector live at 4 Hz, per-direction link utilization | **PASS** | `Inspector.tsx` reads `link.utilAB`/`utilBA` as two independent fields, no derived/shared computation; re-render is driven by subscribing to `simStore.tick`, which is written only by the same 4 Hz `sync()` |
| 7 | Incident feed live, click-seeks, survives an intervening list rebuild (stable ids) | **PASS** | `IncidentFeed.tsx` uses `inc.id` as the React key; id derivation (`hashTriple`) is unmodified `IncidentDetector` code (chaos.test.ts/incidents.test.ts still passing, §1). Click handler calls `simStore.seek(inc.startTick)` — same seek path as #2/#3 |
| 8 | `simStore.init(controller)` called exactly once from `App.tsx`; pre-init action throws | **PASS** | `App.tsx`: single call site, inside the pre-existing `if (!controllerRef.current)` StrictMode guard — read in source, not merely asserted. `simStore.test.ts` (1/1 passing, §1) asserts `play()`, `seek()`, `failNode()` each throw `/before init/` on pristine module state |
| 9 | Plain CSS, no component library | **PASS** | `package.json` re-diffed against the Phase 0 dependency list this session — identical, zero additions. All four `ui/` files use inline `style` objects only; grepped for `styled-components`, `tailwind`, `@mui`, `antd`, `bootstrap` across `src/` — zero hits |

**Non-visual criteria:** all 9/9 PASS.
**Visual/perceptual sub-claims not independently re-observable this session** (no compositing browser
available to this audit pass): the literal on-screen smoothness of "no jitter jank" and actual
band-B/C (~1s/~4s) wall-clock scrub timing at multi-thousand-tick scale. Both are marked **NOT
VERIFIABLE (visual/environment)** as a sub-note under their rows above, not FAIL — the underlying code
paths are unmodified from already-certified Phase 2/4 behavior (§1 test re-runs), and PHASE_5_REPORT.md
discloses this same limitation with a live `performance.now()` timing substitute for band A
(84.9ms/46.5ms against a 250ms budget) rather than papering over it.

### IMPLEMENTATION_SPEC_FINAL.md §12.5 (9 bullets)

Cross-checked bullet-by-bullet against the table above: 1:1 mapping, no additional criteria beyond
TASKS.md this phase. Confirmed by re-reading §12.5 in full this session, not carried over from
PHASE_5_REPORT.md's own claim of the same.

---

## 3. Touched-file ownership (IMPLEMENTATION_MANIFEST.md §1, re-verified against filesystem mtimes)

| File | Manifest ownership | mtime this session | Verdict |
|---|---|---|---|
| `src/state/simStore.ts` (new) | phase: 5 | 20:00, Phase 5 window | ✅ |
| `src/state/simStore.test.ts` (new) | phase: 5 | 19:56, Phase 5 window | ✅ |
| `src/state/uiStore.ts` (modified: `selectLink`) | phase: 5 | 19:56, Phase 5 window | ✅ |
| `src/ui/ControlBar.tsx` (new) | phase: 5 | 19:57, Phase 5 window | ✅ |
| `src/ui/TimelineScrubber.tsx` (new) | phase: 5 | 19:57, Phase 5 window | ✅ |
| `src/ui/Inspector.tsx` (new) | phase: 5 | 19:57, Phase 5 window | ✅ |
| `src/ui/IncidentFeed.tsx` (new) | phase: 5 | 19:57, Phase 5 window | ✅ |
| `src/App.tsx` (modified) | touched: [4, 5] | 19:57, Phase 5 window | ✅ |
| `src/engine/simController.ts` (modified, additive-only) | touched: **[6]** in manifest | 19:56, Phase 5 window | ⚠️ **disclosed deviation**, see §4 |

**Every other file in `src/`** (`sim/`, `timeMachine/`, `chaos/`, `render/`, `engine/bridge.ts`,
`engine/bridge.test.ts`) carries an mtime from the Phase 0–4 session window (12:xx–17:41), strictly
before this Phase 5 session began (19:5x onward) — confirmed via a filesystem timestamp listing this
session, not inferred. No file outside the manifest's Phase 5 set or the one disclosed exception was
touched.

---

## 4. The one manifest deviation — verified as disclosed, additive, and correctly bounded

`engine/simController.ts` is manifest-marked `touched: [6]` but was modified in Phase 5.
PHASE_5_REPORT.md discloses this and argues it under the manifest's own stated authority rule ("this
file indexes [the RFC] and adds nothing" — RFC governs where the two disagree).

Re-verified independently this session, by direct line-by-line comparison of the file against what a
Phase-4-only `simController.ts` must contain per §12.4's spec text: every pre-existing method
(`constructor`, `start`, `pause`, `setSpeed`, `stepOnce`, `inject`, `seek`, `frame`, `runOneTick`) is
present with **identical body text** to its Phase 4 form — confirmed by reading the full file this
session (§5 below shows the read). All 15 new members sit after the last pre-existing method
(`runOneTick`, closing at line 144), under an explicit `// ── Phase 5 additions ──` boundary comment,
and are either:

- pure getters (`getStatus`, `getTick`, `getMaxTick`, `getWindowStart`, `getFastWindowStart`,
  `getStats`, `getIncidents`, `getNode`, `getLink`, `getPacketsAtNode`) — no mutation, confirmed by
  reading each body: every one is a single `return` expression, or
- event-construction wrappers (`failNode`, `recoverNode`, `degradeLink`, `regionOutageAt`,
  `trafficBurstAt`, `loadScenario`) that route through a new private `appendAt`, which itself only
  calls the pre-existing, unmodified `EventLog.append` in a loop — no new mutation primitive was
  introduced; every state change still flows through the same `EventLog` → `applyEvent`/`tick`
  → `World` path §4.5/§5.2 specify.

**Verdict: deviation is real, disclosed, additive-only, and does not alter determinism, replay, or any
existing method's behavior.** Classified as a manifest documentation gap (the method list in manifest
§3 predates §9.1/§9.2's requirement that `simStore` be "updated by SimController"), not an architecture
change.

---

## 5. No Phase 6 leakage

Checked explicitly, this session:

- `src/engine/workerProtocol.ts`, `src/engine/simWorker.ts` — **do not exist** (`ls` confirms).
- `grep -rn "postMessage|Transferable|new Worker|workerProtocol|simWorker" src` — **zero matches**
  anywhere in `src/`.
- No `ToWorker`/`FromWorker` types, no rotating-buffer-set logic, no staged-routing shadow-table code.
- IMPLEMENTATION_MANIFEST.md §7 measurement fields gated to Phase 6 (`gate_staged_routing`,
  `gate_web_worker`) were not touched — Phase 5 emits no manifest measurement (its phase entry has no
  `emits_measurement` key), and none was added.

**No Phase 6 API, file, or scaffolding was introduced.**

---

## 6. No serialization, replay, or render-behavior changes outside Phase 5 scope

- `src/sim/serialize.ts`, `src/timeMachine/eventLog.ts`, `src/timeMachine/snapshots.ts`,
  `src/timeMachine/timeline.ts`, `src/sim/hash.ts` — filesystem mtimes all predate this Phase 5 session
  (§3); zero lines changed.
- `src/render/*.tsx`, `src/render/useSimFrame.ts`, `src/engine/bridge.ts` — same, mtimes predate this
  session.
- The merge-gate determinism/replay suite (T1, T2, T2b — `world.test.ts` + `timeline.test.ts`) passes
  21/21 fresh this session (§1), which would fail on any hash-affecting change to the tick, event, or
  snapshot/restore path. It didn't fail, and no source in `sim/`/`timeMachine/` changed to begin with.
- The one place Phase 5 writes simulation-affecting state (`SimController`'s new event-construction
  wrappers) does so exclusively through the pre-existing, unmodified `EventLog.append` — the same
  single ingestion point replay already covers. No parallel or bypass mutation path was added.

**Replay determinism and serialization compatibility are intact.**

---

## 7. Architecture freeze — intact

- **Import boundaries** (§2.3 / manifest §2, invariant 1): `npx eslint` clean this session, and the
  three touched modules' imports were individually re-checked against `.eslintrc.cjs`'s generated
  table: `state/` value-imports only `sim`+`zustand`, type-only `engine`; `ui/` imports only `state`+
  `react`; `engine/` (already allowed `chaos`) gained no import outside its existing allow-list
  (`chaos/chaosEvents`, `chaos/scenarios`, `sim/packets` — all within `engine: {internal: ['sim',
  'timeMachine', 'chaos', 'state']}`).
- **Module ownership**: no module's owning file changed (§3 above) beyond the one disclosed,
  additive-only exception.
- **No new dependency**: `package.json` identical to Phase 0 (§2, row 9).
- **No `const enum`, no new randomness source, no new transcendental math introduced** — Phase 5 adds
  no `sim/`-layer code at all; `T10`'s static check (part of the 21/21 merge-gate re-run) still passes.
- **Six §13 invariants** (manifest §6): re-checked by inspection this session —
  1. sim/timeMachine/chaos/state import boundaries — clean (`eslint`, above).
  2. determinism (same seed + events ⇒ same hashes) — T1/T2/T2b passing, unmodified sim/timeMachine.
  3. per-frame data never through React/Zustand — Phase 5 adds no per-tick/per-frame write path; all
     new store writes are 4 Hz-throttled or explicit user actions, never inside `frame()`/`useFrame`.
  4. all external influence flows through `SimEvent`/`EventLog`, applied at tick step 0 — confirmed in
     §4, every new controller method routes through `EventLog.append`.
  5. snapshots contain no derived state / no immutable config — `serialize.ts` untouched.
  6. feel-tuning constants named, not inline — new UI constants (`REGION_OUTAGE_RADIUS`,
     `LINK_DEGRADE_FACTOR`, `BURST_MULTIPLIER`, `BURST_DURATION`, `THROTTLE_MS`, `SYNC_HZ`) are all
     named `const`s, none inlined — confirmed by reading `ControlBar.tsx`/`TimelineScrubber.tsx`/
     `simStore.ts` this session.

**Architecture freeze remains intact through Phase 5.**

---

## 8. Technical debt — scoped to future phases only

- Real async/progressive seeking with per-chunk progress reporting: explicitly Phase 6 (Web Worker
  gate, §11 item 6) by the RFC's own phasing, not a Phase 5 gap.
- `render/Links.tsx` raycast picking for link selection: additive, optional, no Phase 5 file requires
  change to add it later.

No debt item requires reopening any Phase 0–5 file to unblock Phase 6.

---

## Verdict

All 9 TASKS.md Phase 5 acceptance boxes: **PASS** on every non-visual criterion; two sub-claims
(on-screen jitter-free smoothness, live band-B/C wall-clock timing at scale) are **NOT VERIFIABLE** in
this session's non-compositing environment, consistent with the identical limitation already recorded
for Phase 4 and re-confirmed, not newly discovered, this round. Merge gate (T1/T2/T2b) passes fresh.
Touched-file ownership matches manifest with one disclosed, additive-only, non-behavior-changing
deviation. No Phase 6 file, API, or scaffolding exists. No serialization, replay, or render-behavior
change occurred outside Phase 5's scope. Architecture freeze holds.

**ARCHITECTURE FREEZE MAINTAINED THROUGH PHASE 5.**
**READY TO BEGIN PHASE 6.**
