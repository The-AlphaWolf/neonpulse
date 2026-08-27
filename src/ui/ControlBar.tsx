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
  padding: '8px 10px',
  borderRadius: 8,
  border: '1px solid #1e293b',
  background: 'rgba(4,5,10,0.82)',
  backdropFilter: 'blur(6px)',
  color: '#e2e8f0',
  fontFamily: 'monospace',
  fontSize: 12,
  maxWidth: 300,
};

const btnStyle: CSSProperties = {
  background: '#0f172a',
  color: '#7dd3fc',
  border: '1px solid #334155',
  borderRadius: 4,
  padding: '4px 9px',
  cursor: 'pointer',
};

// A disabled button with no explanation reads as broken. These get an explicit
// "why" instead, and the section header says what unlocks them.
const lockedBtnStyle: CSSProperties = { ...btnStyle, color: '#475569', borderColor: '#1e293b', cursor: 'not-allowed' };

const sectionStyle: CSSProperties = {
  width: '100%',
  marginTop: 4,
  color: '#64748b',
  fontSize: 10,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
};

export default function ControlBar() {
  const status = useSimStore((s) => s.status);
  const speed = useSimStore((s) => s.speed);
  const selectedNode = useUiStore((s) => s.selectedNode);
  const selectedLink = useUiStore((s) => s.selectedLink);

  const nodeLocked = selectedNode === null;
  const linkLocked = selectedLink === null;
  const nodeHint = nodeLocked ? 'Select a node in the scene first' : undefined;
  const linkHint = linkLocked ? 'Enter a link id in the Inspector first' : undefined;

  return (
    <div style={barStyle}>
      <div style={{ ...sectionStyle, marginTop: 0 }}>Playback</div>
      <button
        style={btnStyle}
        title={status === 'running' ? 'Pause the simulation' : 'Resume the simulation'}
        onClick={() => (status === 'running' ? useSimStore.getState().pause() : useSimStore.getState().play())}
      >
        {status === 'running' ? 'Pause' : 'Play'}
      </button>
      <button style={btnStyle} title="Advance exactly one tick" onClick={() => useSimStore.getState().stepOnce()}>Step</button>
      {SPEEDS.map((s) => (
        <button
          key={s}
          title={`Run at ${s}x speed`}
          style={{ ...btnStyle, borderColor: speed === s ? '#7dd3fc' : '#334155', background: speed === s ? '#0c4a6e' : '#0f172a' }}
          onClick={() => useSimStore.getState().setSpeed(s)}
        >
          {s}x
        </button>
      ))}

      <div style={sectionStyle}>Scenario — preset chaos</div>
      <select
        style={{ ...btnStyle, width: '100%' }}
        title="Load a scripted sequence of failures"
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
      <div style={sectionStyle}>
        {nodeLocked ? 'Break things — click a node first' : `Break things — node ${selectedNode}`}
      </div>
      <button
        style={nodeLocked ? lockedBtnStyle : btnStyle}
        disabled={nodeLocked}
        title={nodeHint ?? 'Take this node offline — traffic must route around it'}
        onClick={() => selectedNode !== null && useSimStore.getState().failNode(selectedNode)}
      >
        Fail Node
      </button>
      <button
        style={nodeLocked ? lockedBtnStyle : btnStyle}
        disabled={nodeLocked}
        title={nodeHint ?? 'Bring this node back online'}
        onClick={() => selectedNode !== null && useSimStore.getState().recoverNode(selectedNode)}
      >
        Recover Node
      </button>
      <button
        style={nodeLocked ? lockedBtnStyle : btnStyle}
        disabled={nodeLocked}
        title={nodeHint ?? `Fail every node within ${REGION_OUTAGE_RADIUS} hops — a whole datacentre going dark`}
        onClick={() => selectedNode !== null && useSimStore.getState().regionOutage(selectedNode, REGION_OUTAGE_RADIUS)}
      >
        Region Outage
      </button>
      <button
        style={nodeLocked ? lockedBtnStyle : btnStyle}
        disabled={nodeLocked}
        title={nodeHint ?? `Flood ${BURST_MULTIPLIER}x traffic from here for ${BURST_DURATION} ticks`}
        onClick={() => selectedNode !== null && useSimStore.getState().trafficBurst(selectedNode, BURST_MULTIPLIER, BURST_DURATION)}
      >
        Traffic Burst
      </button>
      <button
        style={linkLocked ? lockedBtnStyle : btnStyle}
        disabled={linkLocked}
        title={linkHint ?? `Cut link ${selectedLink} to ${LINK_DEGRADE_FACTOR * 100}% capacity`}
        onClick={() => selectedLink !== null && useSimStore.getState().degradeLink(selectedLink, LINK_DEGRADE_FACTOR)}
      >
        Degrade Link
      </button>
    </div>
  );
}
