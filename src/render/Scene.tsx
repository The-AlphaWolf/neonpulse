// §8: Canvas, camera, lights — the scene root. Composes the three instanced
// objects (Nodes, Links, Packets) plus the dev-only HUD required from Phase 4
// onward (§11: tick p95 / fillBuffers count / draw calls / fps). React
// renders this structure once; nothing here re-renders on sim data (§8.2) —
// per-tick/per-frame writes all live in useSimFrame.ts, driven by refs.
import { useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, Stats } from '@react-three/drei';
import * as THREE from 'three';
import { useUiStore } from '../state/uiStore';
import type { SimController } from '../engine/simController';
import { Nodes } from './Nodes';
import { Links } from './Links';
import { Packets } from './Packets';
import { useSimFrame } from './useSimFrame';
import type { SimMeshRefs } from './useSimFrame';

interface Props {
  controller: SimController;
}

// Reads renderer.info + controller.devStats every frame and writes straight
// into a DOM node via ref — never React state, so the HUD costs nothing in
// re-renders (§8.2's "no React re-renders during steady-state running").
function Hud({ controller, hudRef }: { controller: SimController; hudRef: React.RefObject<HTMLDivElement | null> }) {
  const { gl } = useThree();
  // §12.6 task 1: dev HUD must show tick p95, fillBuffers time, draw calls,
  // fps (fps also shown by drei's <Stats> panel; this line adds a numeric
  // reading so it's loggable/screenshottable alongside the other figures).
  const lastFrameTimeRef = useRef(performance.now());
  const fpsRef = useRef(0);
  useFrame(() => {
    const el = hudRef.current;
    if (!el) return;
    const now = performance.now();
    const dt = now - lastFrameTimeRef.current;
    lastFrameTimeRef.current = now;
    if (dt > 0) fpsRef.current = fpsRef.current === 0 ? 1000 / dt : fpsRef.current * 0.9 + (1000 / dt) * 0.1;

    const info = gl.info.render;
    const { fillBufferCallsLastFrame, lastFillBuffersMs, tickCostP95Ms } = controller.devStats;
    el.textContent =
      `tick ${controller.buffers.tick} · tick p95 ${tickCostP95Ms.toFixed(2)}ms · ` +
      `fillBuffers ${lastFillBuffersMs.toFixed(2)}ms (${fillBufferCallsLastFrame}/frame) · ` +
      `draws ${info.calls} · tris ${info.triangles} · fps ${fpsRef.current.toFixed(0)}`;
  });
  return null;
}

function SceneContents({ controller, refs, hudRef }: { controller: SimController; refs: SimMeshRefs; hudRef: React.RefObject<HTMLDivElement | null> }) {
  useSimFrame(controller, refs);
  return (
    <>
      <ambientLight intensity={0.4} />
      <directionalLight position={[50, 80, 50]} intensity={0.6} />
      <Nodes ref={refs.nodes} buffers={controller.buffers} />
      <Links ref={refs.links} buffers={controller.buffers} />
      <Packets ref={refs.packets} buffers={controller.buffers} />
      <OrbitControls makeDefault />
      {/* §11 requires the dev HUD, not a production one — the fps panel and
          telemetry line are debug instrumentation and read as clutter to an
          end user, so both are dev-only. `import.meta.env.DEV` is statically
          false in a build, so Stats/Hud drop out of the bundle entirely. */}
      {import.meta.env.DEV && <Stats />}
      {import.meta.env.DEV && <Hud controller={controller} hudRef={hudRef} />}
    </>
  );
}

export default function Scene({ controller }: Props) {
  const nodesRef = useRef<THREE.InstancedMesh>(null);
  const linksRef = useRef<THREE.LineSegments>(null);
  const packetsRef = useRef<THREE.InstancedMesh>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const refs: SimMeshRefs = { nodes: nodesRef, links: linksRef, packets: packetsRef };

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <Canvas
        camera={{ position: [0, 0, 900], far: 5000 }}
        gl={{ antialias: true }}
        onPointerMissed={() => useUiStore.getState().selectNode(null)}
      >
        <color attach="background" args={['#04050a']} />
        <SceneContents controller={controller} refs={refs} hudRef={hudRef} />
      </Canvas>
      <div
        ref={hudRef}
        style={{
          display: import.meta.env.DEV ? 'block' : 'none',
          position: 'absolute',
          top: 8,
          left: 8,
          padding: '4px 8px',
          background: 'rgba(0,0,0,0.6)',
          color: '#7dd3fc',
          fontFamily: 'monospace',
          fontSize: '12px',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
}
