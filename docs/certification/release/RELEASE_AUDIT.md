# NEONPULSE — Release Audit (independent)

**Auditor role:** independent release certification, Architecture Freeze in effect.
**Date:** 2026-08-27
**Method:** repository contents only. Prior conversations, prior phase reports, and
`NEONPULSE_V1_CERTIFICATION.md` were read as *claims to be tested*, not as evidence.
Every PASS below is backed by a command run in this session or by source read in this
session.
**Toolchain as run:** Node v24.18.0, npm 11.16.0, TypeScript 6.0.3, vitest 4.1.11, vite 8.2.2.

---

## 0. Outcome

One release blocker was found, reproduced, root-caused, fixed, and covered by a
regression test. Everything else passed.

| | |
|---|---|
| Blockers found | 1 |
| Blockers fixed | 1 |
| Blockers outstanding | **0** |
| Non-blocking findings | 5 (§9) |
| Final verdict | **CERTIFIED FOR v1.0 RELEASE** — see `RELEASE_CERTIFICATION.md` |

---

## 1. BLOCKER B-1 — §6.4 branch semantics never reached the shipping path

**Severity:** release blocker. Violates `change_control.priority_order` rank 2
(`replay_correctness`) and a Phase 2 acceptance criterion.
**Status:** FIXED and regression-tested in this session.

### 1.1 What the spec requires

`IMPLEMENTATION_SPEC_FINAL.md` §6.4:

> Seeking backward then injecting a new event **truncates the future**:
> `log.truncateAfter(t)`, `snapshots.truncateAfter(t)`, resume live from `t`.

§12.2 acceptance: *"Branch test: seek back, inject new event, resume; future truncated;
the branched timeline is itself deterministic."*

### 1.2 What the code did

`truncateAfter` was defined on both `EventLog` and `SnapshotStore` and was **never called
from production code**. Verified by exhaustive grep — the only call sites in the entire
repository were inside a test:

```
src/timeMachine/eventLog.ts:52    (definition)
src/timeMachine/snapshots.ts:83   (definition)
src/timeMachine/timeline.test.ts:287,288,306,307   (the test calls them itself)
```

`SimController.seek()` replaced the World and reset the detector but truncated nothing;
`SimController.inject()` / `appendAt()` appended without checking whether the controller
was sitting in the past. The Phase 2 branch test passed because **the test performs the
truncation the application never performs**, then asserts on the result. Nothing had ever
asserted that the app reaches that code.

The prior certification recorded this as PASS twice
(`NEONPULSE_V1_CERTIFICATION.md` lines 316 and 367) on the strength of that test, and
`PHASE_5_CERTIFICATION.md` line 34 reasoned that because Phase 5 added no truncation
logic, the behaviour was "entirely `Timeline`/`EventLog`'s pre-existing, unmodified Phase 2
contract". The premise was correct; the conclusion did not follow, because no phase ever
wired that contract in.

### 1.3 Reproduction — consequence 1: stale future events still fire

Driving `SimController` exactly as the UI does (scrubber → `seek`, chaos button → append):

```
run 320 ticks live; schedule a regionOutage (fail now + recover +100)
seek(back 200)          // user drags the scrubber into the past
failNode(21)            // user clicks a chaos button -> spec: truncate the future
count events scheduled after the branch point
```

Result: **27 events survived**; the correct count is 1 (the newly injected one). The
abandoned timeline's schedule continued to fire on the branch.

### 1.4 Reproduction — consequence 2 (the serious one): seeks restore a world that never existed

`SnapshotStore.capture` appends to band A unconditionally, and `nearestAtOrBefore` resolves
a tick tie by keeping the **first** entry found. After a branch, the abandoned timeline's
snapshots remain in band A ahead of the branch's own snapshots for the same ticks, so they
win every tie.

```
run 300 ticks
seek(100); failNode(3)   // branch
run forward to 200       // branch simulates ticks 101..200
liveHash   = hash(world at tick 200 on the branch)
seek(200)                // seek to a tick just simulated
seekedHash = hash(world after the seek)
```

```
AssertionError: seek to a just-simulated tick must reproduce the branch,
                not the abandoned timeline
- Expected  1642114583      (the branch's tick 200)
+ Received   502923432      (the discarded timeline's tick 200)
```

Seeking to a tick the user had *just watched happen* restored a different world. This is a
replay-correctness failure — rank 2 in `change_control.priority_order`, above everything
except determinism itself.

### 1.5 Root cause

Single omission: no production code path connected "the controller is positioned in the
past" to "the next appended event invalidates the abandoned future". Both stores exposed
the required operation; the controller never invoked it.

### 1.6 Fix — minimum necessary

Two files, 17 lines of production code. No new module, no API redesign, no behaviour
change on any non-branching path.

**`src/timeMachine/timeline.ts`** — one method on the class that already owns both stores
and the scrubber extent:

```ts
truncateAfter(tick: Tick): void {
  this.log.truncateAfter(tick);
  this.snapshots.truncateAfter(tick);
  this.latestTick = tick;
  this.captureDeferred = false;
}
```

`log` + `snapshots` are the two calls §6.4 names verbatim. `latestTick` is reset so the
scrubber stops advertising ticks that no longer exist (§12.5: *"scrubber extent updates"*)
— without it the extent stays stale for as long as the sim is paused after the branch.
`captureDeferred` is cleared so a snapshot deferred by an in-flight staged routing
recompute cannot fire against the truncated ladder.

**`src/engine/simController.ts`** — arm on a backward seek, consume on the next append:

```ts
private branchPending = false;

seek(t: Tick): void {
  this.branchPending = t < this.timeline.maxTick();
  ...
}

private appendAt(events: SimEvent[]): void {
  if (this.branchPending) {
    this.branchPending = false;
    this.timeline.truncateAfter(this.world.tick);
  }
  for (const e of events) this.log.append(e);
}
```

`inject()` now routes through `appendAt()` so the guard has exactly one home and every
input path — `inject`, the five chaos wrappers, `loadScenario` — is covered by it.

**Why a flag rather than truncating inside `seek()`:** §6.4 branches on *input after a
backward seek*, not on the seek itself. Truncating in `seek()` would make scrubbing back
destroy the future unconditionally, so the user could never scrub forward again.

**Why not truncate on every append:** `loadScenario` and `regionOutage` append batches
spanning many future ticks in one call, and two separate inputs can land on the same tick.
An unconditional truncate-before-append would have each append delete the previous one.
Both cases are covered by dedicated regression tests.

### 1.7 Regression test

New file `src/engine/simController.test.ts` (T11), five cases:

| Case | Asserts |
|---|---|
| rewind + inject discards the abandoned future events | exactly 1 event after the branch point, and it is the injected one |
| after branching, seeking a just-simulated tick reproduces the branch | §1.4's hash equality |
| the branched timeline is itself deterministic end to end | two identical build-and-branch runs hash-equal |
| seeking alone does not truncate | seek back then forward returns to the identical present hash |
| a multi-tick batch is not truncated by its own later events | `regionOutage`'s +100 recover batch survives, and survives a later independent input |

**Verified to actually catch the regression:** with the guard disabled
(`if (false && this.branchPending)`), cases 1 and 2 fail and 3–5 pass. With the guard
restored, 5/5 pass.

---

## 2. Repository structure vs `IMPLEMENTATION_MANIFEST.md` §1 — PASS

39 source files under `src/`, 5,374 lines. Every path in the manifest's `files:` tree
exists; nothing outside it exists except test files.

| Group | Manifest | On disk | Verdict |
|---|---|---|---|
| root | `index.html`, `package.json`, `tsconfig.json`, `vite.config.ts`, `.eslintrc.cjs` | all 5 | ✅ |
| `src/` | `main.tsx`, `App.tsx` | both | ✅ |
| `sim/` | 9 files | all 9 | ✅ |
| `timeMachine/` | 3 files | all 3 | ✅ |
| `chaos/` | 3 files | all 3 | ✅ |
| `engine/` | `bridge.ts`, `simController.ts` (+2 **gated**) | both; gated pair correctly absent | ✅ |
| `render/` | 5 files | all 5 | ✅ |
| `state/` | 2 files | both | ✅ |
| `ui/` | 4 files | all 4 | ✅ |

`tsconfig.json` has `strict: true`, `isolatedModules: true`, `noUnusedLocals`,
`noUnusedParameters`, `noFallthroughCasesInSwitch` — matches the Phase 0 requirement.

**Dependency conformance.** `package.json` declares exactly the six runtime packages and
the five dev packages the manifest permits (plus `@types/*` and the eslint TypeScript
plugin/parser, which are type and lint support for packages already on the list). No
lodash, no date library, no UI kit. `npm install` reports **0 vulnerabilities**.

---

## 3. Architecture freeze — PASS

- No file outside the manifest tree. No new module, no new dependency, no renamed export.
- Zero occurrences of `TODO`, `FIXME`, `XXX`, `HACK`, `not implemented`, `unimplemented`
  anywhere in `src/`.
- The only production change made during this audit is B-1's fix: 17 lines across two
  existing files, implementing a spec section that was already normative. Full delta is
  itemised in `RELEASE_MANIFEST.md` §3.

---

## 4. Module boundaries and import rules — PASS (enforcement proven, not assumed)

Every import in all 39 files was enumerated and checked against manifest §2.

| Module | Imports observed | Permitted | Verdict |
|---|---|---|---|
| `sim/` | only `./*` (tests add `vitest`, `node:fs`, `node:path`) | `sim` only | ✅ |
| `timeMachine/` | `../sim/*`, `./*` — **no `chaos/`** | `sim` | ✅ |
| `chaos/` | `../sim/*`, `./*` | `sim` | ✅ |
| `engine/` | `sim`, `timeMachine`, `chaos`, `./bridge` | those + `state` | ✅ |
| `render/` | `../state/uiStore`, `../engine/*` (**`import type` only**), react, three, @react-three/* | engine, state, react, three | ✅ |
| `state/` | `zustand`, `../sim/types`, `import type { SimController }` | sim, zustand, type-only engine | ✅ |
| `ui/` | `../state/*`, react | state, react | ✅ |

`render/` reaches `engine/` exclusively through `import type`, which is stricter than the
table requires. `state/simStore.ts` type-imports `SimController` and receives the instance
through `init()` — the `engine ⇄ state` cycle §9.2 rule 0 exists to prevent is absent.

**Proof the lint rules bite.** Config inspection is not evidence; four deliberate
violations were planted and linted:

```
src/sim/__probe.ts        1:1  error  'zustand' import is restricted from being used
src/sim/__probe.ts        2:1  error  '../timeMachine/eventLog' ... restricted by a pattern
src/timeMachine/__probe.ts 1:1 error  '../chaos/incidents' ... restricted by a pattern
src/state/__probe.ts      1:1  error  '../engine/simController' ... @typescript-eslint/no-restricted-imports
src/ui/__probe.ts         1:1  error  'three' import is restricted from being used
src/ui/__probe.ts         2:1  error  '../sim/world' ... restricted by a pattern
✖ 6 problems (6 errors, 0 warnings)
```

All four Phase 0 lint acceptance criteria are therefore satisfied, including the
type-only distinction: a **value** import of `SimController` inside `state/` errors, while
the `import type` in the real `simStore.ts` passes. Probe files were deleted; the tree is
clean.

---

## 5. Public API surface — PASS

Every symbol named in manifest §3 is exported from the RFC-designated file, exactly once.
Types (21 in `sim/types.ts`), `sim_engine` (17 functions), `serialization` (2),
`time_machine` (3 classes + `ReplayObserver`), `chaos` (7 constructors, `Scenario`,
`scenarios`, `IncidentDetector`), `bridge`, `stores`, `controller` — all present.

`PacketStatus` / `DropReason` are frozen `as const` objects plus derived union types, not
`const enum`, as §4.4 requires under `isolatedModules`.

Exports beyond the §3 list were each checked against the RFC:

| Extra export | Status |
|---|---|
| `RoutingStageState`, `STAGED_DESTS_PER_TICK`, `beginOrRestartRoutingStage`, `advanceRoutingStage`, `isRoutingStageActive` | §11 item 5 staged recompute — covered by the certification addendum |
| `CASCADE_UTIL_THRESHOLD/SUSTAIN_TICKS/DEGRADE_FACTOR`, `MAX_BASE_LATENCY` | §13 invariant 6 named feel-tuning constants — covered |
| `createPacketPool`, `createRenderBuffers`, `flushLinkInFlight`, `statusPenalty`, `hashTriple`, `SimStatus`, `useSimStore`, `useUiStore` | cross-file helpers — covered |
| `SimController` Phase 5 additions (`getStatus`…`trafficBurstAt`, `loadScenario`, `devStats`) | documented in-source and in `PHASE_5_REPORT.md` |
| `EventLog.advance`, `SnapshotStore.getConfig` | documented in-source; **not** in the addendum — see finding F-2 |
| `Timeline.truncateAfter` | added by B-1's fix; recorded in `RELEASE_MANIFEST.md` §3 |

Manifest §3's own addendum states the list is "the normative *specified* interface … not
an exhaustive export manifest", which is the standard these were held to.

---

## 6. Determinism and replay invariants — PASS (independently re-verified at target scale)

The shipped suite was not taken as sufficient. An independent harness was written against
the manifest's `scale_target` (500 nodes / 1,990 links generated / 10,000 packet pool)
and run in this session; it was then deleted.

| Check | Result |
|---|---|
| Two independently created worlds, 2,500 ticks with 5 mid-stream chaos events, `hashParts` compared every 250 ticks | **identical at every checkpoint**; final `hash = 73719735`, 499,907 packets spawned |
| T5 conservation `spawned === delivered + dropped + inFlight + queued` at target scale | **holds** |
| 12 seeks (incl. tick 0, mid-run, and the final tick) each hash-equal to the recorded live hash | **all 12 match** |
| Worst band-A seek latency | **224.8 ms** (criterion ≤ 250 ms) |
| Snapshot store stays inside budget | 2,329,162 B used of 67,108,864 B |
| `ReplayObserver` rebuilds the incident list over the replayed range, ids included | **identical JSON** |
| Retention ladder span | **126.3 min** retained in 38.4 MB (criterion > 20 min inside 64 MB) |

Invariant-by-invariant against manifest §6:

1. **Import purity** — §4 above, lint-proven.
2. **Same seed + same log ⇒ same component hashes** — verified above and by T1/T2/T2b.
3. **Per-frame data never through React or Zustand** — `useSimFrame` reads
   `controller.buffers` (typed arrays) and writes THREE objects directly; the only store
   contact is `useUiStore.getState()`, a snapshot read that creates no subscription. Node
   colour/scale, link colours and packet attributes are gated on `buffers.tick` changing,
   so they run at ≤30 Hz; only `uAlpha` is written per frame.
4. **All external influence via `SimEvent` + `EventLog` at step 0** — `applyEvent` is
   called only from `tick()` step 0; `SimController.inject` appends to the log and never
   calls `applyEvent`. Confirmed by reading every call site.
5. **Snapshots carry no derived or immutable state** — `serialize` emits no `routing`,
   no `adjacency`, no `config`; `deserialize` rebuilds adjacency from links, allocates a
   zeroed routing table, and sets `routingDirty = true` / `routingEverComputed = false`.
   Independently verified: the first tick after a restore reproduces the pre-serialization
   routing table element-for-element.
6. **Named feel constants; K derived not tuned** — every tuning value is a named module
   constant; K is computed from the measured tick cost (`0.586 ms ⇒ K = 426` in this
   session's run).

**Staged routing × replay (the Phase 6 risk area) was audited specifically.** `routingStage`
is derived state, is not snapshotted, and is not hashed — so a snapshot taken mid-stage
would restore into a different table than the live run held. Three mechanisms close this,
and all three are present: `Timeline.onTick` defers capture while `isRoutingStageActive`,
so no snapshot moment ever has a stage running; `Timeline.seek` converges the table with a
full synchronous `recomputeRouting` before the first replayed tick and clears
`routingDirty`, putting the restored World in exactly the state a live World occupies at a
snapshot boundary; and `world.ts` step 3 keeps a World's first-ever recompute synchronous
so a restored World's routing is complete immediately. `timeline.test.ts` covers the
specific case of a topology event landing on the first replayed tick.

---

## 7. Serialization compatibility — PASS

- Version + packet-field-count header (`FORMAT_VERSION = 2`, `PACKET_FIELD_COUNT = 11`).
  Both corruption cases are rejected with a descriptive throw; independently re-verified.
- `deserialize` also validates `nodeCount` and `maxPackets` against the supplied config.
- Round-trip is hash-equal, and a restored twin stays component-identical to a
  never-serialized world for 500 further chaos-laced ticks at target scale.
- Every mutable field round-trips, including `SimLink.capacity`, `status` and
  `overloadTicks` — the three the Phase 3 cascade rule mutates at runtime. Missing any of
  them would desynchronize a post-restore cascade; `serialize.test.ts` asserts the
  identical future cascade tick specifically.
- Node ring queues are emitted in **logical** order from `queueHead` and restored with
  `queueHead = 0`; `hash.ts` walks the same logical order, so a live world and a
  restored twin hash equal.
- Measured snapshot size at target scale in this session: **437,210 bytes** (the shipped
  suite's own run reported 441,370). See finding F-1 on the ~20% criterion.

---

## 8. Acceptance criteria, Phases 0–6

### Phase 0 — Scaffold: PASS
`npm run dev` serves the shell (verified — see below); `vitest run` passes; `npm run build`
succeeds; all four lint-boundary criteria proven by planted violations (§4).

### Phase 1 — Simulation core: PASS
T1, T4, T4b, T5, T5b, T6, T10 all pass. Measured this session: steady-state
**0.673 ms/tick** at target scale (criterion ≤ 4 ms); full 500-destination routing sweep
**17.219 ms** (expected 5–10 ms, > 30 ms would flag a comparison heap — under the
threshold, and the algorithm is Dial's bucket queue over a prebuilt CSR adjacency, read and
confirmed). `hash()` excludes `routing` — asserted by direct mutation. `routing` is an
`Int16Array`; `createWorld` throws above 32,767 nodes. No `.shift(` in production `sim/`;
`readPacket` is called from no production file. Every `baseLatency` is an integer across
all three topologies.

### Phase 2 — Time Machine: PASS *(after B-1)*
T2, T2b, T3 pass. Band-A seek 224.8 ms ≤ 250 ms at the derived K. Retention 126–159 min
> 20 min inside 64 MB; `bytesUsed()` never exceeds the budget; tick 0 never evicted; the
A→B→C promotion ladder is exercised and the promoted snapshots stay seekable. A tick with
no events returns the shared frozen empty array. `EventLog.append` throws on
`e.tick <= currentTick`. **The branch criterion now passes on the shipping path**, not only
inside a test that performs its own truncation.

### Phase 3 — Chaos engine: PASS
All seven vocabulary constructors produce events `applyEvent` consumes with asserted state
effect. Cascade flips at exactly tick M with a ≥2-deep crafted cascade, hash-verified
across two runs. `cascade-primer` reliably produces a cascade incident; `random-chaos` is
event-list-identical under a fixed seed; all three scenarios replay deterministically, and
scenario generation perturbs `world.rngState` not at all (asserted). Incident ids are
derived via `hashTriple(startTick, kindOrdinal, primarySubjectId)` — never a counter — so
they survive `reset()` + replay. T8 replay parity passes; independently re-verified through
a real `Timeline.seek` with the observer wired, which the shipped T8 does not do (F-3).

### Phase 4 — Rendering: PASS with a measurement caveat
T9 passes. Read and confirmed in source: three meshes → three draw calls; packets use
`aPrev`/`aCurr` instanced attributes with shader-side `mix(aPrev, aCurr, uAlpha)` and no
per-packet `Matrix4`; `useFrame`'s packet path writes only `uAlpha` per frame;
`InstancedMesh.count` tracks `PacketPool.highWater` with slot-indexed buffers and no
compaction; `fillBuffers` is called at most twice per frame (`if (n - i <= 2)` in
`frame()`, with a per-frame counter in `devStats`); `seek()` fills both buffers and resets
`alpha = 0`, so scrubbing cannot streak. Triangle budget holds analytically: 500 nodes ×
20 tri + ≤10,000 packets × 2 tri ≤ 30,000, under the ~50k criterion, with node geometry at
20 ≤ 80 tri/instance. **Caveat:** live `renderer.info` and fps at 1×/2×/4× remain
unmeasured — no compositing browser is available in this environment (screenshot returns
*"the Browser pane is not displayed, so the page is not compositing frames"*). This
matches the null values already recorded in the manifest and is unchanged by this audit.

### Phase 5 — UI and state: PASS
App boots clean and every panel mounts. Verified live in this session against a freshly
started dev server: `<canvas>` present with a **WebGL 2.0** context, **zero console
errors**, and the full control surface rendered — `Pause`, `Step`, `0.5x/1x/2x/4x`, the
scenario dropdown (`random-chaos`, `cascade-primer`, `rush-hour`), all five chaos buttons,
the scrubber (`input[type=range]`), Inspector, and `Incidents (0)`. `simStore.init` is
called once from `App.tsx`, and a unit test asserts that an action before `init` throws.
Plain CSS only; no component library. Store sync is throttled to 4 Hz and hands out fresh
copies of `stats`/`incidents` so in-place mutation cannot defeat Zustand's equality check.
Editing the past now truncates and the scrubber extent follows (B-1).

### Phase 6 — Performance hardening: PASS
Gate discipline is correct in both directions.
- `gate_staged_routing` **tripped** (36.5–47.1 ms > 30 ms) → staged recompute built;
  re-measured 13.1–15.8 ms, under the ≤ 20 ms criterion.
- `gate_web_worker` **not tripped** (tick p95 0.6–1.0 ms ≪ 4 ms) → worker **not** built,
  which is the documented valid outcome. Confirmed: `src/engine/workerProtocol.ts` and
  `simWorker.ts` do not exist, and a repository-wide scan for `ToWorker`, `FromWorker`,
  `new Worker`, `postMessage`, `SharedArrayBuffer` and `worker_threads` returns **zero
  hits** in `src/`.
- Dev HUD exposes `lastTickCostMs`, `tickCostP95Ms`, `fillBufferCallsLastFrame`,
  `lastFillBuffersMs`; draw calls and fps come from drei's `<Stats>`.
- Worst-case fps at 1× is not independently measurable here (same environment limit as
  Phase 4).

---

## 9. Non-blocking findings

**F-1 — Snapshot size is 27% under the §6.5 estimate, outside the stated "~20%".**
Criterion: *"Measured snapshot size is within ~20% of §6.5's ~600 KB all-binary
estimate."* Measured 437,210 B ≈ 27% under. The miss is favourable — smaller snapshots buy
more retained history at the same budget (126 min vs the > 20 min criterion) — and the
criterion exists to catch a size blowup. Documented in `PHASE_2_REPORT.md` as a leaner
concrete encoding (~38 vs ~48 bytes/packet). No action.

**F-2 — Two public methods are undocumented in the manifest §3 addendum.**
`EventLog.advance(tick)` and `SnapshotStore.getConfig()` are both load-bearing, both
explained in source comments, and both absent from §3's method lists *and* from the
certification addendum that enumerates the authorised extras. Documentation gap in the
prior certification, not a code defect. Now recorded in `RELEASE_MANIFEST.md` §2.

**F-3 — T8's "replay parity" does not exercise a replay.**
`incidents.test.ts` re-walks the tick sequence from tick 0 with a fresh detector rather
than passing `detector.onTick` to `Timeline.seek`, which is what §12.3's criterion
literally names. The file says so honestly in its header. The integration was verified
independently in this audit through a real `Timeline.seek` with the observer wired, and it
holds. Consider promoting that into the suite post-v1.

**F-4 — Seeking exactly onto a snapshot tick leaves the incident feed empty.**
`Timeline.seek` replays `(snapshotTick, target]`, so a target that lands exactly on a
retained snapshot replays zero ticks and the freshly `reset()` detector observes nothing.
Within spec — §7.4 scopes the rebuild to *"across the replayed range"* — but a user
clicking an incident whose `startTick` coincides with a K boundary sees the feed clear.
Cosmetic; out of scope under the freeze.

**F-5 — The project is not under version control.**
`git rev-parse` reports *"not a git repository"*. Audit item 10 ("working tree is clean")
therefore cannot be verified against a baseline. What *can* be stated: `src/` contains only
`.ts`/`.tsx` files with no stray, backup or temporary files; the repository root holds only
manifest-listed configs plus the documentation set; `dist/` is reproducible from a clean
build. There is also no `.gitignore`, so initialising a repository as-is would commit
`node_modules/` and `dist/`. Recommend `git init` plus a `.gitignore` before tagging.

**Environment note (not a repo defect).** `npm ci` failed with
`EPERM: operation not permitted, unlink … rolldown-binding.win32-x64-msvc.node` — a
concurrently running dev server in this folder holds the native binding open. `npm install`
then restored the full tree cleanly (189 packages, 0 vulnerabilities) and all four
verification commands pass against it.

---

## 10. Commands run, verbatim results

All run fresh in this session, after `npm install` reinstalled the dependency tree.

| Command | Result |
|---|---|
| `npm install` | `added 189 packages … found 0 vulnerabilities` — exit 0 |
| `npx tsc --noEmit` | no output — **exit 0** |
| `npx eslint . --ext .ts,.tsx` | no output — **exit 0** |
| `npx eslint .` | no output — **exit 0** |
| `npx vitest run` | **Test Files 10 passed (10) · Tests 73 passed (73)** — exit 0 |
| `npm run build` | `✓ 595 modules transformed` · `dist/assets/index-*.js 1,135.92 kB │ gzip: 313.49 kB` · `✓ built in 3.33s` — **exit 0** |

Build emits one advisory (`Some chunks are larger than 500 kB after minification`). It is
a bundler size hint, not an error; three.js dominates the bundle and code-splitting a
single-page WebGL app is out of scope under the freeze.

Test count moved 68 → 73: the five new B-1 regression cases.

---

## 11. Scope discipline

No Phase 7 work was started. No architectural enhancement was proposed or made. The only
production change is the minimum required to close B-1 against a spec section that was
already normative and already had an acceptance criterion. Two temporary verification
harnesses and four lint probe files were created during the audit and all were deleted;
`find src -type f -not -name "*.ts" -not -name "*.tsx"` returns nothing.
