// §12.5 task 4: three zones from fastWindowStart()/windowStart(); seeks
// throttled to 10 Hz, coalesced to the latest target (trailing-edge, so a
// fast drag never floods `seek`); release flushes immediately.
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { useSimStore } from '../state/simStore';

const THROTTLE_MS = 100; // 10 Hz (§11 item 4, §12.5 Risks: "throttle seeks to 10 Hz")

const wrapStyle: CSSProperties = {
  position: 'absolute',
  left: 8,
  right: 8,
  bottom: 8,
  padding: '6px 10px',
  borderRadius: 8,
  border: '1px solid #1e293b',
  background: 'rgba(4,5,10,0.82)',
  backdropFilter: 'blur(6px)',
  fontFamily: 'monospace',
  fontSize: 11,
  color: '#e2e8f0',
};

const trackStyle: CSSProperties = { position: 'relative', height: 8, borderRadius: 4, overflow: 'hidden' };
const inputStyle: CSSProperties = { width: '100%', margin: '4px 0 0', background: 'transparent' };

export default function TimelineScrubber() {
  const tick = useSimStore((s) => s.tick);
  const maxTick = useSimStore((s) => s.maxTick);
  const windowStart = useSimStore((s) => s.windowStart);
  const fastWindowStart = useSimStore((s) => s.fastWindowStart);
  const status = useSimStore((s) => s.status);

  const pendingRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  function scheduleSeek(t: number): void {
    pendingRef.current = t;
    if (timerRef.current) return; // already scheduled — will pick up the latest pendingRef value
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (pendingRef.current !== null) {
        useSimStore.getState().seek(pendingRef.current);
        pendingRef.current = null;
      }
    }, THROTTLE_MS);
  }

  function flushNow(): void {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (pendingRef.current !== null) {
      useSimStore.getState().seek(pendingRef.current);
      pendingRef.current = null;
    }
  }

  const extent = Math.max(1, maxTick);
  const pctPreWindow = (windowStart / extent) * 100;
  const pctBandBC = (fastWindowStart / extent) * 100 - pctPreWindow;
  const pctBandA = 100 - pctPreWindow - pctBandBC;

  return (
    <div style={wrapStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span>
          <span style={{ color: '#7dd3fc' }}>Timeline</span> — drag to rewind · tick {tick} / {maxTick}
          {status === 'seeking' ? ' · seeking…' : ''}
        </span>
        <span style={{ color: '#64748b', fontSize: 10 }}>
          <span style={{ color: '#16a34a' }}>■</span> instant &nbsp;
          <span style={{ color: '#b45309' }}>■</span> slower &nbsp;
          <span style={{ color: '#374151' }}>■</span> full replay
        </span>
      </div>
      <div style={trackStyle}>
        <div style={{ position: 'absolute', inset: 0, display: 'flex' }}>
          <div style={{ width: `${pctPreWindow}%`, background: '#374151' }} title="pre-window: full replay from tick 0" />
          <div style={{ width: `${pctBandBC}%`, background: '#b45309' }} title="bands B/C: slower seek" />
          <div style={{ width: `${pctBandA}%`, background: '#16a34a' }} title="band A: fast seek (≤250ms)" />
        </div>
      </div>
      <input
        style={inputStyle}
        type="range"
        min={0}
        max={maxTick}
        value={tick}
        onChange={(e) => scheduleSeek(Number(e.target.value))}
        onPointerUp={flushNow}
      />
    </div>
  );
}
