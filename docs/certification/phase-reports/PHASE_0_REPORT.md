# PHASE 0 REPORT — Scaffold

**Status:** Complete, self-audited and corrected. Awaiting approval to start Phase 1.

## Self-audit findings (post-hoc review against TASKS.md / SPEC / MANIFEST)

| # | Finding | Fix |
|---|---|---|
| 1 | `dist/` build artifact left in tree from an earlier validation run — not a Phase 0 owned file per MANIFEST §1 | Removed |
| 2 | `.eslintrc.cjs` `engine/` override didn't block `react`/`three`/`react-dom`/`zustand`. §2.3's table is an allow-list (`engine` may import only `sim, timeMachine, chaos, state`); anything else — including packages — must be blocked. This was inconsistent with how `sim/`, `timeMachine/`, `chaos/` were already done, and would have let `engine/bridge.ts` or `simController.ts` quietly pull in `three` in Phase 4, undetected. | Rewrote `.eslintrc.cjs` to generate every module's override from one `TABLE` object (allowed internal siblings + allowed external packages per row), instead of seven hand-duplicated override blocks. Eliminates the class of bug, not just this instance. |
| 3 | Same manual-duplication risk had left `render/`, `state/`, `ui/` overrides blocking an incomplete package set (e.g. `render/` didn't block `react-dom`, `ui/` didn't block `@react-three/*`) | Covered by the same rewrite (#2) |

Re-validated with a full probe sweep — one deliberate violation per module row (14 total, covering every `may_import` boundary in §2.3, not just the 3 cases TASKS.md names) plus the one `import type` exception — all 14 correctly failed, the type-only exception correctly passed. Probes created and removed; tree confirmed clean after.

No other drift found: `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `src/main.tsx`, `src/App.tsx` match MANIFEST ownership and TASKS.md tasks as originally implemented.

## Spec deviations (flagged, user-approved)

TASKS.md/MANIFEST dependency list is literal ("No others" / `forbidden: any package not listed above`) but insufficient to satisfy two of TASKS.md's own frozen acceptance criteria under plain ESLint + a bare `tsconfig`:

1. **`import type` vs value-import distinction** (Phase 0 acceptance box 3, and Phase 5 task 1) requires a TypeScript-aware ESLint parser — `import type` is TS syntax; the core `espree` parser cannot even parse it, let alone treat it differently from a value import. Added dev-only: `@typescript-eslint/parser`, `@typescript-eslint/eslint-plugin`.
2. **`strict: true` + zero TS errors** on `react`/`react-dom` JSX requires their type declarations. Added dev-only: `@types/react`, `@types/react-dom`.

Both are dev-only, zero runtime/architecture/API impact. User chose this option over the literal-list (would have failed the acceptance box) or escalation. Raise under §14.3 for the frozen manifest to be updated if this is to bind future phases too.

## Dependencies added

Runtime (per manifest, unchanged): `react`, `react-dom`, `three`, `@react-three/fiber`, `@react-three/drei`, `zustand`

Dev (per manifest, unchanged): `typescript`, `vite`, `@vitejs/plugin-react`, `vitest`, `eslint`

Dev (deviation, see above): `@typescript-eslint/parser`, `@typescript-eslint/eslint-plugin`, `@types/react`, `@types/react-dom`

`eslint` pinned to `^8.57.1` (not v9) so `.eslintrc.cjs` legacy config, as named explicitly by TASKS.md, works without a flat-config migration.

## Project tree

```
package.json
tsconfig.json
vite.config.ts
.eslintrc.cjs
index.html
src/
├── main.tsx
└── App.tsx
```

## Validation results

| Check | Command | Result |
|---|---|---|
| Build | `npm run build` (tsc --noEmit && vite build) | ✅ pass, 0 errors, 0 warnings |
| Test | `npm test` (vitest run) | ✅ pass, empty suite, exit 0 |
| Lint | `npm run lint` | ✅ pass, 0 errors |
| Dev server | `npm run dev` | ✅ serves shell, HTTP 200 |
| Lint probe: `import * as THREE from 'three'` in `src/sim/` | temp file, removed after | ✅ failed lint as required |
| Lint probe: `import '../chaos/x'` in `src/timeMachine/` | temp file, removed after | ✅ failed lint as required |
| Lint probe: value `import { SimController } from '../engine/x'` in `src/state/` | temp file, removed after | ✅ failed lint as required |
| Lint probe: `import type { SimController } from '../engine/x'` in `src/state/` | temp file, removed after | ✅ passed lint as required |

## Acceptance criteria (TASKS.md Phase 0)

| # | Criterion | Status |
|---|---|---|
| 1 | `npm run dev` serves the shell | Pass |
| 2 | `npm test` runs an empty suite and passes | Pass |
| 3 | `npm run build` succeeds | Pass |
| 4 | Lint fails on deliberate `import three` inside `src/sim/` | Pass |
| 5 | Lint fails on deliberate `import '../chaos/incidents'` inside `src/timeMachine/` | Pass |
| 6 | Lint fails on deliberate value import of `../engine/simController` inside `src/state/`, passes on equivalent `import type` | Pass |

**Definition of Done:** all six boxes green. No source file exists outside `index.html`, `package.json`, `tsconfig.json`, `vite.config.ts`, `.eslintrc.cjs`, `src/main.tsx`, `src/App.tsx`. Confirmed by directory listing above.

## Stop

Phase 0 complete. Not starting Phase 1 without explicit approval.
