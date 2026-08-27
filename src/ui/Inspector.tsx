// §12.5 task 6: node or link detail, live at 4 Hz (the same rate simStore
// syncs at — subscribing to `tick` is what re-renders this panel). Packet
// detail goes through simStore.inspectPacketsAtNode, which is
// readPacket()-backed and never holds a pool reference (§9.1 note).
import type { CSSProperties } from 'react';
import { useSimStore } from '../state/simStore';
import { useUiStore } from '../state/uiStore';

const panelStyle: CSSProperties = {
  position: 'absolute',
  top: 8,
  left: 8,
  bottom: 8,
  width: 260,
  overflowY: 'auto',
  padding: '8px 10px',
  background: 'rgba(0,0,0,0.6)',
  color: '#e2e8f0',
  fontFamily: 'monospace',
  fontSize: 11,
  borderRadius: 8,
  border: '1px solid #1e293b',
  backdropFilter: 'blur(6px)',
  marginTop: 40, // below the dev HUD in Scene.tsx's top-left corner
};

export default function Inspector() {
  // Subscribing to tick is the panel's 4 Hz refresh clock (simStore syncs
  // it at that rate); node/link/packet detail is re-pulled fresh below.
  useSimStore((s) => s.tick);
  const selectedNode = useUiStore((s) => s.selectedNode);
  const selectedLink = useUiStore((s) => s.selectedLink);
  const linkCount = useSimStore((s) => s.linkCount);

  const node = selectedNode !== null ? useSimStore.getState().inspectNode(selectedNode) : undefined;
  const link = selectedLink !== null ? useSimStore.getState().inspectLink(selectedLink) : undefined;
  const packets = selectedNode !== null ? useSimStore.getState().inspectPacketsAtNode(selectedNode) : [];

  return (
    <div style={panelStyle}>
      <div>
        <label>
          Link:{' '}
          <input
            type="number"
            min={0}
            max={Math.max(0, linkCount - 1)}
            value={selectedLink ?? ''}
            placeholder="id"
            style={{ width: 60 }}
            onChange={(e) => useUiStore.getState().selectLink(e.target.value === '' ? null : Number(e.target.value))}
          />
        </label>
      </div>

      {node && (
        <div style={{ marginTop: 8 }}>
          <div>Node {node.id} — {node.kind}</div>
          <div>status: {node.status}</div>
          <div>queue: {node.queueCount}/{node.queueCapacity}</div>
          <div>processed this tick: {node.processedThisTick}</div>
          <div style={{ marginTop: 4 }}>packets ({packets.length}):</div>
          {packets.slice(0, 20).map((p) => (
            <div key={p.id}>
              #{p.id} → {p.dst} hops {p.hops} ttl {p.ttl}
            </div>
          ))}
        </div>
      )}

      {link && (
        <div style={{ marginTop: 8 }}>
          <div>Link {link.id}: {link.a} ↔ {link.b}</div>
          <div>status: {link.status}</div>
          <div>capacity: {link.capacity}/tick</div>
          <div>latency: {link.baseLatency} ticks</div>
          <div>util A→B: {(link.utilAB * 100).toFixed(1)}%</div>
          <div>util B→A: {(link.utilBA * 100).toFixed(1)}%</div>
        </div>
      )}

      {!node && !link && (
        <div style={{ marginTop: 10, color: '#64748b', lineHeight: 1.5 }}>
          <div style={{ color: '#7dd3fc' }}>Nothing selected.</div>
          <div style={{ marginTop: 6 }}>
            Click any router in the scene to see its status, queue depth and the packets sitting on it — and to unlock the
            chaos controls top-right.
          </div>
          <div style={{ marginTop: 6 }}>Links have no click target: type a link id above to inspect one.</div>
        </div>
      )}
    </div>
  );
}
