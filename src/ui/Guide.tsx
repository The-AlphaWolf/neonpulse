// Onboarding + live headline stats. Presentation only: reads simStore/uiStore
// like every other panel in ui/ and calls no controller action, so nothing
// here can affect simulation, replay or serialization.
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { useSimStore } from '../state/simStore';
import { useUiStore } from '../state/uiStore';

const SEEN_KEY = 'neonpulse.guide.seen';

// localStorage throws outright in some privacy modes — a guide overlay is not
// worth taking the whole app down for, so both accesses are guarded.
function seenBefore(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function markSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* non-persistent session — the guide simply shows again next time */
  }
}

const stripStyle: CSSProperties = {
  position: 'absolute',
  top: 8,
  left: '50%',
  transform: 'translateX(-50%)',
  display: 'flex',
  alignItems: 'center',
  gap: 14,
  padding: '7px 14px',
  borderRadius: 8,
  border: '1px solid #1e293b',
  background: 'rgba(4,5,10,0.82)',
  backdropFilter: 'blur(6px)',
  color: '#e2e8f0',
  fontSize: 12,
  whiteSpace: 'nowrap',
  pointerEvents: 'auto',
};

const labelStyle: CSSProperties = { color: '#64748b', fontSize: 10, letterSpacing: '0.06em', textTransform: 'uppercase' };
const valueStyle: CSSProperties = { fontFamily: 'monospace', fontSize: 14 };

const helpBtnStyle: CSSProperties = {
  width: 22,
  height: 22,
  borderRadius: '50%',
  border: '1px solid #334155',
  background: '#0f172a',
  color: '#7dd3fc',
  cursor: 'pointer',
  fontSize: 12,
  lineHeight: '20px',
  padding: 0,
};

const backdropStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'grid',
  placeItems: 'center',
  background: 'rgba(2,3,7,0.78)',
  backdropFilter: 'blur(3px)',
  zIndex: 10,
};

const cardStyle: CSSProperties = {
  width: 'min(560px, calc(100vw - 48px))',
  maxHeight: 'calc(100vh - 48px)',
  overflowY: 'auto',
  padding: '22px 26px 20px',
  borderRadius: 12,
  border: '1px solid #1e293b',
  background: '#080a12',
  color: '#cbd5e1',
  fontSize: 13,
  lineHeight: 1.55,
  boxShadow: '0 24px 60px rgba(0,0,0,0.6)',
};

const stepNumStyle: CSSProperties = {
  flex: '0 0 auto',
  width: 20,
  height: 20,
  borderRadius: '50%',
  background: '#0f172a',
  border: '1px solid #334155',
  color: '#7dd3fc',
  fontSize: 11,
  display: 'grid',
  placeItems: 'center',
};

const startBtnStyle: CSSProperties = {
  marginTop: 18,
  width: '100%',
  padding: '9px 0',
  borderRadius: 6,
  border: '1px solid #0ea5e9',
  background: '#0c4a6e',
  color: '#e0f2fe',
  fontSize: 13,
  cursor: 'pointer',
};

const STEPS: Array<[string, string]> = [
  ['Click any glowing node', 'Its queue, status and in-flight packets appear in the left Inspector — and the chaos buttons top-right wake up for that node.'],
  ['Break it', 'Hit Fail Node, Region Outage or Traffic Burst. Watch traffic reroute around the damage and incidents appear bottom-right.'],
  ['Rewind it', 'Drag the timeline at the bottom. The whole network replays deterministically — the same seed always produces the same run.'],
];

// Colours mirror render/useSimFrame.ts (NODE_STATUS_COLOR, LINK_BASE_COLOR,
// LINK_HOT_COLOR) and render/Packets.tsx (PACKET_COLOR). If those change, this
// list is wrong — a legend that lies is worse than no legend.
const LEGEND: Array<[string, string]> = [
  ['#22d3ee', 'Router, healthy. It grows as its queue fills up.'],
  ['#f59e0b', 'Router, degraded — overloaded but still passing traffic.'],
  ['#3a3f4a', 'Router, failed. Nothing routes through it.'],
  ['#ffffff', 'The router you have selected.'],
  ['#123a4a', 'Link, idle.'],
  ['#ff2fd0', 'Link, saturated — brighter pink means closer to capacity.'],
  ['#7dd3fc', 'A packet in flight.'],
];

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.15 }}>
      <span style={labelStyle}>{label}</span>
      <span style={valueStyle}>{value}</span>
    </div>
  );
}

export default function Guide() {
  const [open, setOpen] = useState(() => !seenBefore());
  const stats = useSimStore((s) => s.stats);
  const nodeCount = useSimStore((s) => s.nodeCount);
  const linkCount = useSimStore((s) => s.linkCount);
  const selectedNode = useUiStore((s) => s.selectedNode);

  function dismiss(): void {
    markSeen();
    setOpen(false);
  }

  return (
    <>
      <div style={stripStyle}>
        <span style={{ fontWeight: 600, letterSpacing: '0.14em', color: '#22d3ee', fontSize: 13 }}>NEONPULSE</span>
        <span style={{ color: '#334155' }}>|</span>
        <Stat label="delivered" value={stats.delivered.toLocaleString()} />
        <Stat label="dropped" value={stats.dropped.toLocaleString()} />
        <Stat label="in flight" value={stats.inFlight.toLocaleString()} />
        <Stat label="queued" value={stats.queued.toLocaleString()} />
        <Stat label="avg latency" value={`${stats.avgLatencyTicks.toFixed(1)}t`} />
        <button style={helpBtnStyle} title="What is this?" onClick={() => setOpen(true)}>?</button>
      </div>

      {!open && selectedNode === null && (
        <div
          style={{
            position: 'absolute',
            top: 58,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '5px 12px',
            borderRadius: 999,
            background: 'rgba(12,74,110,0.85)',
            border: '1px solid #0ea5e9',
            color: '#e0f2fe',
            fontSize: 12,
            pointerEvents: 'none',
          }}
        >
          Click a node to inspect it and unlock the chaos controls
        </div>
      )}

      {open && (
        <div style={backdropStyle} onClick={dismiss}>
          <div style={cardStyle} onClick={(e) => e.stopPropagation()}>
            <div style={{ letterSpacing: '0.16em', color: '#22d3ee', fontSize: 15, fontWeight: 600 }}>NEONPULSE</div>
            <p style={{ margin: '6px 0 0', color: '#94a3b8' }}>
              A live simulation of {nodeCount.toLocaleString()} routers wired by {linkCount.toLocaleString()} links, moving real
              packets. Break it on purpose, then rewind and watch exactly how it fell over.
            </p>

            <div style={{ marginTop: 18, color: '#7dd3fc', fontSize: 11, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
              Try this
            </div>
            {STEPS.map(([title, body], i) => (
              <div key={title} style={{ display: 'flex', gap: 10, marginTop: 10 }}>
                <span style={stepNumStyle}>{i + 1}</span>
                <div>
                  <div style={{ color: '#e2e8f0' }}>{title}</div>
                  <div style={{ color: '#94a3b8', fontSize: 12 }}>{body}</div>
                </div>
              </div>
            ))}

            <div style={{ marginTop: 18, color: '#7dd3fc', fontSize: 11, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
              Legend
            </div>
            {LEGEND.map(([color, text]) => (
              <div key={text} style={{ display: 'flex', alignItems: 'center', gap: 9, marginTop: 6 }}>
                <span style={{ width: 10, height: 10, borderRadius: '50%', background: color, flex: '0 0 auto' }} />
                <span style={{ color: '#94a3b8', fontSize: 12 }}>{text}</span>
              </div>
            ))}

            <div style={{ marginTop: 14, color: '#64748b', fontSize: 12 }}>
              Drag to orbit the camera, scroll to zoom. Speed and pause live top-right.
            </div>

            <button style={startBtnStyle} onClick={dismiss}>Start exploring</button>
          </div>
        </div>
      )}
    </>
  );
}
