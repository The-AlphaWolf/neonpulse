// Layout shell. Phase 4: constructs SimController and renders the scene.
// Phase 5 adds simStore.init(controller) and the UI panels before this
// component grows further (manifest: App.tsx touched: [4, 5]).
import { useRef } from 'react';
import { SimController } from './engine/simController';
import Scene from './render/Scene';
import ControlBar from './ui/ControlBar';
import TimelineScrubber from './ui/TimelineScrubber';
import Inspector from './ui/Inspector';
import IncidentFeed from './ui/IncidentFeed';
import Guide from './ui/Guide';
import { useSimStore } from './state/simStore';
import type { SimConfig } from './sim/types';

// §1.4 scale target. K (snapshotInterval) is the measured value recorded in
// IMPLEMENTATION_MANIFEST.md §7 (floor(250 / tick_cost_ms), Phase 2's
// re-measurement) — not re-derived here, per §4.2's own instruction not to
// hard-code a figure from one run; this is that recorded figure.
const TARGET_CONFIG: SimConfig = {
  seed: 20260827,
  tickRate: 30,
  nodeCount: 500,
  topology: 'scale-free',
  trafficRate: 200,
  packetTtl: 24,
  packetMaxAge: 600,
  snapshotInterval: 424,
  snapshotBudgetBytes: 67_108_864,
  maxPackets: 10_000,
};

export default function App() {
  // useRef (not useState/useMemo) so exactly one SimController survives
  // React StrictMode's dev-only double-invoke — constructing two would spin
  // up two independent worlds and silently leak one.
  const controllerRef = useRef<SimController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new SimController(TARGET_CONFIG);
    // §9.2 rule 0: init() before any panel renders. Same construction guard
    // as the controller itself, so StrictMode's double-invoke can't call it
    // twice (a second init would clear the sync timer, harmless, but the
    // rule is "exactly once" — keep it that way).
    useSimStore.getState().init(controllerRef.current);
    controllerRef.current.start();
    // Console hook for manual acceptance checks (chaos injection, seeking).
    (window as unknown as Record<string, unknown>).simController = controllerRef.current;
  }

  return (
    // 100%, not 100vw: 100vw ignores the scrollbar gutter and forced a
    // horizontal overflow on every browser that reserves one.
    <div style={{ position: 'relative', width: '100%', height: '100%', background: '#04050a', overflow: 'hidden' }}>
      <Scene controller={controllerRef.current} />
      <ControlBar />
      <TimelineScrubber />
      <Inspector />
      <IncidentFeed />
      <Guide />
    </div>
  );
}
