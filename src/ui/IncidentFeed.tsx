// §12.5 task 7: live incident list; click seeks to startTick. Incident ids
// are derived (hashTriple), not counters (§4.8), so a key/click target
// survives an intervening seek rebuilding the list underneath it.
import type { CSSProperties } from 'react';
import { useSimStore } from '../state/simStore';

const panelStyle: CSSProperties = {
  position: 'absolute',
  right: 8,
  bottom: 8,
  width: 280,
  maxHeight: '40%',
  overflowY: 'auto',
  padding: '6px 8px',
  background: 'rgba(0,0,0,0.6)',
  color: '#e2e8f0',
  fontFamily: 'monospace',
  fontSize: 11,
};

const SEVERITY_COLOR = ['', '#facc15', '#fb923c', '#f87171']; // index by severity 1..3

export default function IncidentFeed() {
  const incidents = useSimStore((s) => s.incidents);

  return (
    <div style={panelStyle}>
      <div style={{ marginBottom: 4, color: '#94a3b8' }}>Incidents ({incidents.length})</div>
      {[...incidents].reverse().map((inc) => (
        <div
          key={inc.id}
          style={{ cursor: 'pointer', color: SEVERITY_COLOR[inc.severity], padding: '2px 0' }}
          onClick={() => useSimStore.getState().seek(inc.startTick)}
        >
          [{inc.startTick}{inc.endTick === -1 ? '→now' : `–${inc.endTick}`}] {inc.kind}: {inc.summary}
        </div>
      ))}
    </div>
  );
}
