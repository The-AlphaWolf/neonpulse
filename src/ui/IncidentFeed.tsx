// §12.5 task 7: live incident list; click seeks to startTick. Incident ids
// are derived (hashTriple), not counters (§4.8), so a key/click target
// survives an intervening seek rebuilding the list underneath it.
import type { CSSProperties } from 'react';
import { useSimStore } from '../state/simStore';

const panelStyle: CSSProperties = {
  position: 'absolute',
  right: 8,
  // Clear of TimelineScrubber, which spans the full width at bottom: 8 and is
  // ~58px tall — at bottom: 8 these two panels overlapped.
  bottom: 74,
  width: 280,
  maxHeight: '40%',
  overflowY: 'auto',
  padding: '7px 9px',
  borderRadius: 8,
  border: '1px solid #1e293b',
  background: 'rgba(4,5,10,0.82)',
  backdropFilter: 'blur(6px)',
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
      {incidents.length === 0 && (
        <div style={{ color: '#64748b', lineHeight: 1.5 }}>
          Network healthy. Break something and failures show up here — click one to jump the timeline back to the moment it
          started.
        </div>
      )}
      {[...incidents].reverse().map((inc) => (
        <div
          key={inc.id}
          title="Jump the timeline to when this started"
          style={{ cursor: 'pointer', color: SEVERITY_COLOR[inc.severity], padding: '2px 0' }}
          onClick={() => useSimStore.getState().seek(inc.startTick)}
        >
          [{inc.startTick}{inc.endTick === -1 ? '→now' : `–${inc.endTick}`}] {inc.kind}: {inc.summary}
        </div>
      ))}
    </div>
  );
}
