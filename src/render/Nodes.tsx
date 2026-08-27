// §8: InstancedMesh nodes, one draw call. Positions are fixed layout (§4.3)
// and set once at construction; only color (status) and scale (load) are
// rewritten later, at tick rate, by useSimFrame.ts. render/ never imports
// sim/ — everything here comes from RenderBuffers's static fields.
import { forwardRef, useImperativeHandle, useMemo } from 'react';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { useUiStore } from '../state/uiStore';
import type { RenderBuffers } from '../engine/bridge';

const NODE_RADIUS = 3; // world units — visual tuning constant (§13.6)
// 20 triangles/node (base icosahedron, detail 0) — well under the 80-triangle
// ceiling (§8.4). Not just headroom: at 500 nodes, detail 1 (80 tri/node)
// alone is 40,000 triangles, which combined with a packet pool's high-water
// mark climbing toward maxPackets (10,000 × 2 tri/quad = 20,000 — §8.4 notes
// the mark can pin high for a whole session) blows the ~50k budget on nodes
// before a single packet is drawn. Detail 0 = 10,000 node triangles, leaving
// comfortable room for 20,000 packet triangles at full pool occupancy.
const NODE_ICOSAHEDRON_DETAIL = 0;

interface Props {
  buffers: RenderBuffers;
}

export const Nodes = forwardRef<THREE.InstancedMesh, Props>(function Nodes({ buffers }, ref) {
  const mesh = useMemo(() => {
    const geometry = new THREE.IcosahedronGeometry(NODE_RADIUS, NODE_ICOSAHEDRON_DETAIL);
    const material = new THREE.MeshBasicMaterial({ toneMapped: false }); // unlit "emissive" neon look, §8.4
    const m = new THREE.InstancedMesh(geometry, material, buffers.nodeCount);
    m.count = buffers.nodeCount; // every node exists for the world's whole lifetime
    const mat = new THREE.Matrix4();
    for (let i = 0; i < buffers.nodeCount; i++) {
      mat.setPosition(buffers.nodePos[i * 3], buffers.nodePos[i * 3 + 1], buffers.nodePos[i * 3 + 2]);
      m.setMatrixAt(i, mat);
      m.setColorAt(i, new THREE.Color('#22d3ee'));
    }
    m.instanceMatrix.needsUpdate = true;
    return m;
    // Deliberately empty deps: buffers is a stable, mutated-in-place object
    // for the whole controller lifetime (§8.1) — its identity never changes.
  }, []);

  useImperativeHandle(ref, () => mesh, [mesh]);

  function handleClick(e: ThreeEvent<MouseEvent>): void {
    e.stopPropagation();
    if (e.instanceId !== undefined) useUiStore.getState().selectNode(e.instanceId);
  }

  return <primitive object={mesh} onClick={handleClick} />;
});
