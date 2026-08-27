# NEONPULSE v1.0 — Technical Debt

**Scope:** Non-blocking items only. Nothing here prevented v1.0 certification.

Everything in this document sits **outside** certified functionality. The certified
behaviour is recorded in `NEONPULSE_V1_CERTIFICATION.md`; the shipped feature set is in
`NEONPULSE_V1_RELEASE_NOTES.md`. Each item below is either a verification gap, a
documentation inaccuracy, or a deliberate deferral — none is a known defect in shipped
behaviour.

The one **blocking** defect found during certification (BD-1, the staged-routing replay
divergence) was fixed and guarded before release and is therefore **not** debt. It is
documented in full in the certification report.

---

## 1. Browser-only verification gaps

These are unmeasured quantities, not known problems. The certifying environment could not
composite browser frames: WebGL 2.0 was available and the app booted correctly, but
`requestAnimationFrame` fired **zero times in 2,002 ms**, so no frames were produced and
no frame-dependent metric could be read.

| ID | Gap | What is needed |
|---|---|---|
| TD-1.1 | fps at 1x, 2x, 4x never measured (`null` in manifest §7) | One run on a machine with a compositing browser and a mid-range GPU. The dev HUD already displays fps |
| TD-1.2 | `cascade-primer` ≥55 fps worst-case at 1x unverified | Same run, with the `cascade-primer` scenario loaded at target scale |
| TD-1.3 | Live `renderer.info` capture of draw calls and triangles never taken | Same run — read the HUD's `draws` and `tris` fields. Expect **3** and **≈27,000**; both were derived analytically and the packet instance count (8,545) was measured live |
| TD-1.4 | Visual checks unverified: packet glide at 0.5x, absence of scrub streaking, two-tone link halves, reroute-on-next-tick, click-select/deselect | Manual acceptance pass. Each mechanism is verified in source; only the visual outcome is unconfirmed |
| TD-1.5 | Zero steady-state React re-renders not confirmed with the DevTools profiler | One profiler session. The structural guarantee (refs + `getState()` snapshot reads + direct `textContent` HUD writes) is verified |

**Priority:** medium. A single acceptance session on suitable hardware closes all five.
Until then these remain honestly marked NOT VERIFIABLE rather than assumed passing.

---

## 2. Documentation inaccuracies

| ID | Item | Status |
|---|---|---|
| TD-2.1 | Manifest §3 asserted "No other public surface exists" while 15+ further symbols are exported (all verified spec-authorised) | **Corrected during certification** via an addendum to §3. Listed here for traceability |
| TD-2.2 | `src/state/simStore.test.ts` is missing from manifest §5's test table, though TASKS.md Phase 5 explicitly requires it | Open. One-line addition to the manifest table. The test itself is correct and required |
| TD-2.3 | TASKS.md Phase 2 expects snapshot size "within ~20% of the ~600 KB all-binary estimate"; the actual encoding produces **441 KB**, 26.4% under | Open. The **estimate** is what is stale, not the code — the concrete binary encoding is leaner than projected. Revise the estimate to ~450 KB rather than changing the implementation |
| TD-2.4 | TASKS.md Phase 2 expects snapshot capture to be "sub-millisecond"; measured **3.2 ms** | Open. Not a performance problem: capture runs once per K (~414) ticks and costs ~0.1% of a 30 Hz tick budget. Revise the wording |
| TD-2.5 | TASKS.md Phase 1 expects a 500-destination routing sweep of "5–10 ms"; consistently measures **17.5–18.9 ms** | Open. Well under the 30 ms threshold that would indicate a heap crept in, and the bucket queue is confirmed by inspection. The expectation was optimistic; the implementation is correct |
| TD-2.6 | Prior phase reports and certifications were not reproducible in every figure (test counts, K, tick cost) | Informational. All values were independently re-derived; see the certification's discrepancy register. Treat the certification report as authoritative going forward |

**Priority:** low. Documentation-only; no behaviour depends on any of these.

---

## 3. Repository hygiene

| ID | Item | Detail |
|---|---|---|
| TD-3.1 | **Not under version control.** `git status` returns `fatal: not a git repository` | Repository integrity was verified by filesystem inspection instead. For a v1.0 release this should be initialised and tagged, so future certifications can verify a clean tree and diff against the frozen baseline. **Highest-value item in this document** |
| TD-3.2 | `window.simController` is exposed in the **production** bundle (`App.tsx`, confirmed present in `dist/assets/index-*.js`) | Deliberate and commented ("Console hook for manual acceptance checks"), and genuinely useful for the manual acceptance pass that TD-1.4 needs. But it exposes full simulation control — `seek`, chaos injection, scenario loading — on `window` in a shipped build. NEONPULSE is a self-contained local visualization with no auth, no user data and no network surface, so this is cosmetic rather than a vulnerability. Suggested fix: gate on `import.meta.env.DEV` — a one-line change, deferred so it does not disturb the certified build |
| TD-3.3 | Production bundle is a single 1,135.60 kB chunk (gzip 313.43 kB); Vite warns above 500 kB | Almost entirely Three.js. Code-splitting a single-page WebGL app that needs Three on first paint would add complexity for no user-visible gain. Revisit only if a second route ever exists |
| TD-3.4 | `dist/` is present in the working tree | Expected build output, ESLint-ignored. Add a `.gitignore` entry when TD-3.1 is done |

---

## 4. Test coverage gaps

| ID | Gap | Detail |
|---|---|---|
| TD-4.1 | **Most suites run below target scale.** T2 replay runs at `nodeCount = 25` | This is exactly what concealed BD-1: at 25 nodes a staged recompute (`STAGED_DESTS_PER_TICK = 100`) always completes within one tick, so the staged and synchronous paths are indistinguishable. The new BD-1 regression case runs at 150 nodes and asserts `nodeCount > STAGED_DESTS_PER_TICK` so it cannot silently degenerate. **Worth auditing the other suites for the same class of scale-dependent blind spot** — any behaviour that only differs above a threshold constant needs at least one case above it |
| TD-4.2 | No test drives the full `SimController` accumulator loop headlessly | The loop was verified manually in-browser during certification (1x/2x/4x, `fillBuffers` ≤ 2/frame). A headless test injecting synthetic timestamps would make that a standing guarantee. `performance.now()` is the only obstacle and is available under Node |
| TD-4.3 | React components, Three.js scene graph, Zustand wiring and shader interpolation are untested | **Deliberate**, per manifest §5 `not_tested_deliberately` and RFC §10. Instanced-mesh component tests assert nothing real. Not debt to repay — recorded so the absence is not later mistaken for an oversight |

**Priority:** TD-4.1 medium (it is the pattern that hid a release blocker), the rest low.

---

## 5. Post-v1 / Phase 7 enhancements

Deliberately deferred. None is required for v1.0.

| ID | Item | Trigger |
|---|---|---|
| TD-5.1 | **Web Worker simulation.** Design already fixed in RFC §12.6; `SimController`'s public surface is intentionally identical in both modes | Build only when the gate trips: main-thread tick p95 > 4 ms, or 60 fps not held at 4x. Currently 0.5–1.6 ms, 4–8× under. Requires **three** rotating transferable buffer sets, never two |
| TD-5.2 | Larger topologies beyond ~2,000 nodes | `Int16Array` routing caps at 32,767 nodes (asserted in `createWorld`). `STAGED_DESTS_PER_TICK` becomes the tuning knob well before that |
| TD-5.3 | Snapshot compression | The versioned header exists so a new format can be introduced without mis-decoding old streams. Only worthwhile if retention beyond ~150 minutes is wanted |
| TD-5.4 | Richer incident classification beyond the three blunt rules | Preserve the derived-stable-id contract — **never introduce a counter**, or timeline rebuilds will break incident-click seeking |
| TD-5.5 | Additional chaos primitives | Extend the `SimEvent` union; anything entering through the event log inherits replay determinism for free |
| TD-5.6 | Topology editing at runtime | Explicitly a §1.3 non-goal for v1. The routing CSR cache assumes link structure is fixed after `createWorld` (it is digest-guarded, so it would degrade in performance rather than break) |

---

## 6. Machine-dependent measurements

Not debt, but a standing caveat that should travel with the project.

`tick_cost_ms` and the `K` derived from it (`floor(250 / tickCostMs)`) are
machine-dependent. Observed on the certifying machine: tick cost **0.549–0.615 ms**,
K **414–422**. The manifest records 0.588 ms and K = 424; `App.tsx` hard-codes
`snapshotInterval: 424`, which sits inside the observed band.

**Re-measure per deployment target.** K is derived from measurement, never tuned by hand
(§13 invariant 6). A materially slower machine yields a smaller K, more frequent snapshots,
and a shorter retained span within the same 64 MB budget — all self-consistent, but worth
confirming rather than assuming.

---

## Summary by priority

| Priority | Items |
|---|---|
| **High** | TD-3.1 (no version control) |
| **Medium** | TD-1.1–1.5 (browser verification pass), TD-4.1 (scale-dependent test blind spots) |
| **Low** | TD-2.x (documentation), TD-3.2–3.4 (hygiene), TD-4.2 |
| **Deferred by design** | TD-4.3, TD-5.x |
