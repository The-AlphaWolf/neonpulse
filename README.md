# NEONPULSE

A deterministic, replayable network-simulation visualizer. A seeded packet-routing
simulation rendered live in Three.js, with a scrubbable time machine and a chaos-injection
engine for triggering and inspecting cascading failures.

**Status:** v1.0.0, certified. See [RELEASE_NOTES_v1.0.md](./RELEASE_NOTES_v1.0.md) for
the full release record and [CHANGELOG.md](./CHANGELOG.md) for phase-by-phase history.

## Quick start

```bash
npm install
npm run dev
```

## Scripts

| Command | Does |
|---|---|
| `npm run dev` | Vite dev server |
| `npm run build` | `tsc --noEmit` then `vite build` |
| `npm test` | `vitest run` |
| `npm run lint` | `eslint . --ext .ts,.tsx` |

## Architecture

Simulation (`src/sim/`), time machine (`src/timeMachine/`), and chaos engine (`src/chaos/`)
are pure, headless, and framework-free. `src/engine/` is the sole bridge to the Three.js
render layer (`src/render/`) and zustand state (`src/state/`, `src/ui/`). Module boundaries
are enforced by `.eslintrc.cjs`. Full file map: [PROJECT_STRUCTURE.md](./PROJECT_STRUCTURE.md).

Design source of truth: [IMPLEMENTATION_SPEC_FINAL.md](./IMPLEMENTATION_SPEC_FINAL.md),
[TASKS.md](./TASKS.md).

## License

MIT — see [LICENSE](./LICENSE).
