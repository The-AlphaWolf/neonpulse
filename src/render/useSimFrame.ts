// §8.2: the useFrame hook. Writes ONE uniform (uAlpha) unconditionally every
// frame for the packet shader's mix(aPrev, aCurr, uAlpha). Everything else —
// node color/scale, link vertex colors, packet aPrev/aCurr/aSize/instance
// count — is gated on the tick having actually advanced (buffers.tick
// changed), so it runs at tick rate (<=30 Hz), never per frame.
import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useUiStore } from '../state/uiStore';
import type { SimController } from '../engine/simController';

export interface SimMeshRefs {
  nodes: React.RefObject<THREE.InstancedMesh | null>;
  links: React.RefObject<THREE.LineSegments | null>;
  packets: React.RefObject<THREE.InstancedMesh | null>;
}

// Neon palette, keyed by the NodeStatus ordinal bridge.ts writes (up/down/degraded).
const NODE_STATUS_COLOR = [new THREE.Color('#22d3ee'), new THREE.Color('#3a3f4a'), new THREE.Color('#f59e0b')];
const NODE_SELECTED_COLOR = new THREE.Color('#ffffff');
const NODE_MIN_SCALE = 0.6;
const NODE_MAX_SCALE = 1.8; // full-queue nodes render at 3x the min scale
const LINK_BASE_COLOR = new THREE.Color('#123a4a');
const LINK_HOT_COLOR = new THREE.Color('#ff2fd0');

export function useSimFrame(controller: SimController, refs: SimMeshRefs): void {
  const lastTick = useRef(-1);
  const tmpColor = useRef(new THREE.Color()).current;
  const tmpMatrix = useRef(new THREE.Matrix4()).current;

  useFrame(() => {
    const alpha = controller.frame(performance.now());
    const buffers = controller.buffers;

    const packets = refs.packets.current;
    if (packets) {
      (packets.material as THREE.ShaderMaterial).uniforms.uAlpha.value = alpha;
    }

    if (buffers.tick === lastTick.current) return;
    lastTick.current = buffers.tick;

    const nodes = refs.nodes.current;
    if (nodes) {
      const selected = useUiStore.getState().selectedNode; // snapshot read, no subscription/re-render
      for (let i = 0; i < buffers.nodeCount; i++) {
        const s = NODE_MIN_SCALE + (NODE_MAX_SCALE - NODE_MIN_SCALE) * buffers.nodeLoad[i];
        tmpMatrix.makeScale(s, s, s);
        tmpMatrix.setPosition(buffers.nodePos[i * 3], buffers.nodePos[i * 3 + 1], buffers.nodePos[i * 3 + 2]);
        nodes.setMatrixAt(i, tmpMatrix);
        const base = NODE_STATUS_COLOR[buffers.nodeStatus[i]] ?? NODE_STATUS_COLOR[0];
        nodes.setColorAt(i, i === selected ? NODE_SELECTED_COLOR : base);
      }
      nodes.instanceMatrix.needsUpdate = true;
      if (nodes.instanceColor) nodes.instanceColor.needsUpdate = true;
    }

    const links = refs.links.current;
    if (links) {
      const colorAttr = links.geometry.getAttribute('color') as THREE.BufferAttribute;
      for (let i = 0; i < buffers.linkCount; i++) {
        tmpColor.copy(LINK_BASE_COLOR).lerp(LINK_HOT_COLOR, Math.min(1, buffers.linkUtil[i * 2]));
        colorAttr.setXYZ(i * 4, tmpColor.r, tmpColor.g, tmpColor.b);
        colorAttr.setXYZ(i * 4 + 1, tmpColor.r, tmpColor.g, tmpColor.b);
        tmpColor.copy(LINK_BASE_COLOR).lerp(LINK_HOT_COLOR, Math.min(1, buffers.linkUtil[i * 2 + 1]));
        colorAttr.setXYZ(i * 4 + 2, tmpColor.r, tmpColor.g, tmpColor.b);
        colorAttr.setXYZ(i * 4 + 3, tmpColor.r, tmpColor.g, tmpColor.b);
      }
      colorAttr.needsUpdate = true;
    }

    if (packets) {
      const geom = packets.geometry;
      const aPrev = geom.getAttribute('aPrev') as THREE.InstancedBufferAttribute;
      const aCurr = geom.getAttribute('aCurr') as THREE.InstancedBufferAttribute;
      const aSize = geom.getAttribute('aSize') as THREE.InstancedBufferAttribute;
      // bridge.ts swaps which physical array plays prev/curr — never reallocates
      // (§8.1/§8.4) — so re-point rather than copy, and only when it changed.
      if (aPrev.array !== buffers.packetPos[0]) {
        aPrev.array = buffers.packetPos[0];
        aPrev.needsUpdate = true;
      }
      if (aCurr.array !== buffers.packetPos[1]) {
        aCurr.array = buffers.packetPos[1];
        aCurr.needsUpdate = true;
      }
      aSize.needsUpdate = true; // same array object every call; bridge mutates it in place
      packets.count = buffers.packetCount; // high-water mark
    }
  });
}
