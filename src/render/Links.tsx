// §8: LineSegments, two independently coloured half-segments per link
// (endpoint -> midpoint, midpoint -> endpoint) — one draw call for every
// link in the graph. Positions are static (fixed layout, §4.3); only vertex
// colors are rewritten later, at tick rate, by useSimFrame.ts.
import { forwardRef, useImperativeHandle, useMemo } from 'react';
import * as THREE from 'three';
import type { RenderBuffers } from '../engine/bridge';

interface Props {
  buffers: RenderBuffers;
}

export const Links = forwardRef<THREE.LineSegments, Props>(function Links({ buffers }, ref) {
  const mesh = useMemo(() => {
    const n = buffers.linkCount;
    const positions = new Float32Array(n * 4 * 3); // 4 verts/link: a, mid, mid, b
    const colors = new Float32Array(n * 4 * 3);
    for (let i = 0; i < n; i++) {
      const a = buffers.linkNodeA[i];
      const b = buffers.linkNodeB[i];
      const ax = buffers.nodePos[a * 3];
      const ay = buffers.nodePos[a * 3 + 1];
      const az = buffers.nodePos[a * 3 + 2];
      const bx = buffers.nodePos[b * 3];
      const by = buffers.nodePos[b * 3 + 1];
      const bz = buffers.nodePos[b * 3 + 2];
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const mz = (az + bz) / 2;
      const o = i * 12;
      positions.set([ax, ay, az, mx, my, mz, mx, my, mz, bx, by, bz], o);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const material = new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false });
    return new THREE.LineSegments(geometry, material);
    // Deliberately empty deps: buffers is a stable object for the controller's
    // whole lifetime (§8.1); positions never change after construction.
  }, []);

  useImperativeHandle(ref, () => mesh, [mesh]);

  return <primitive object={mesh} />;
});
