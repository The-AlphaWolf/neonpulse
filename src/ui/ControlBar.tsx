// §12.5: play/pause/speed/step, plus the four chaos buttons and the
// scenario dropdown. No props — reads simStore/uiStore directly (§12.5
// "UI components take no props"). Plain CSS only, inline (matches
// render/Scene.tsx's convention; no component library, no new CSS file).
import type { CSSProperties } from 'react';
import { useSimStore } from '../state/simStore';
import { useUiStore } from '../state/uiStore';

const SPEEDS = [0.5, 1, 2, 4] as const;
// Scenario names duplicate the literal union in chaos/scenarios.ts — ui/ is
// lint-blocked from importing chaos/ at all (§2.3 table has no entry for
// it), so there is no shared-constant path across that boundary for three
// short strings.
const SCENARIO_NAMES = ['random-chaos', 'cascade-primer', 'rush-hour'] as const;
const REGION_OUTAGE_RADIUS = 2; // named constant (§13.6), not a UI magic number
const LINK_DEGRADE_FACTOR = 0.5;
const BURST_MULTIPLIER = 5;
const BURST_DURATION = 200; // ticks

const barStyle: CSSProperties = {
  position: 'absolute',
  top: 8,
  right: 8,
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
  padding: '6px 8px',
  background: 'rgba(0,0,0,0.6)',
  color: '#e2e8f0',
  fontFamily: 'monospace',
  fontSize: 12,
  maxWidth: 320,
};

const btnStyle: CSSProperties = {
  background: '#0f172a',
  color: '#7dd3fc',
  border: '1px solid #334155',
  borderRadius: 3,
  padding: '3px 8px',
  cursor: 'pointer',
};

export default function ControlBar() {
  const status = useSimStore((s) => s.status);
  const speed = useSimStore((s) => s.speed);
  const selectedNode = useUiStore((s) => s.selectedNode);
  const selectedLink = useUiStore((s) => s.selectedLink);

  return (
    <div style={barStyle}>
      <button style={btnStyle} onClick={() => (status === 'running' ? useSimStore.getState().pause() : useSimStore.getState().play())}>
        {status === 'running' ? 'Pause' : 'Play'}
      </button>
      <button style={btnStyle} onClick={() => useSimStore.getState().stepOnce()}>Step</button>
      {SPEEDS.map((s) => (
        <button key={s} style={{ ...btnStyle, borderColor: speed === s ? '#7dd3fc' : '#334155' }} onClick={() => useSimStore.getState().setSpeed(s)}>
          {s}x
        </button>
      ))}
      <select
        style={btnStyle}
        defaultValue=""
        onChange={(e) => {
          if (e.target.value) useSimStore.getState().loadScenario(e.target.value);
          e.target.value = '';
        }}
      >
        <option value="" disabled>Scenario…</option>
        {SCENARIO_NAMES.map((name) => (
          <option key={name} value={name}>{name}</option>
        ))}
      </select>
      <button style={btnStyle} disabled={selectedNode === null} onClick={() => selectedNode !== null && useSimStore.getState().failNode(selectedNode)}>
        Fail Node
      </button>
      <button style={btnStyle} disabled={selectedNode === null} onClick={() => selectedNode !== null && useSimStore.getState().recoverNode(selectedNode)}>
        Recover Node
      </button>
      <button
        style={btnStyle}
        disabled={selectedLink === null}
        onClick={() => selectedLink !== null && useSimStore.getState().degradeLink(selectedLink, LINK_DEGRADE_FACTOR)}
      >
        Degrade Link
      </button>
      <button
        style={btnStyle}
        disabled={selectedNode === null}
        onClick={() => selectedNode !== null && useSimStore.getState().regionOutage(selectedNode, REGION_OUTAGE_RADIUS)}
      >
        Region Outage
      </button>
      <button
        style={btnStyle}
        disabled={selectedNode === null}
        onClick={() => selectedNode !== null && useSimStore.getState().trafficBurst(selectedNode, BURST_MULTIPLIER, BURST_DURATION)}
      >
        Traffic Burst
      </button>
    </div>
  );
}
