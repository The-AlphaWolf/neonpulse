// §8.3/§8.4: packets are point sprites with GPU-side interpolation — never a
// Matrix4 per packet. Two InstancedBufferAttributes (aPrev, aCurr), 3 floats
// each; the vertex shader computes mix(aPrev, aCurr, uAlpha). Base geometry
// is a single unit quad (2 triangles), instanced maxPackets times — one
// draw call for every packet in the pool. instanceMatrix exists (InstancedMesh
// always allocates it) but the shader never reads it and it is never written
// past construction, so it costs nothing per frame.
import { forwardRef, useImperativeHandle, useMemo } from 'react';
import * as THREE from 'three';
import type { RenderBuffers } from '../engine/bridge';

const PACKET_WORLD_SIZE = 0.9; // world units — visual tuning constant (§13.6)
const PACKET_COLOR = new THREE.Color('#7dd3fc');

const VERTEX_SHADER = /* glsl */ `
  attribute vec3 aPrev;
  attribute vec3 aCurr;
  attribute float aSize;
  uniform float uAlpha;
  uniform float uWorldSize;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec3 center = mix(aPrev, aCurr, uAlpha);
    vec4 mvPosition = modelViewMatrix * vec4(center, 1.0);
    mvPosition.xy += position.xy * aSize * uWorldSize;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision mediump float;
  uniform vec3 uColor;
  varying vec2 vUv;
  void main() {
    float d = length(vUv - 0.5);
    if (d > 0.5) discard;
    float glow = smoothstep(0.5, 0.0, d);
    gl_FragColor = vec4(uColor * glow, glow);
  }
`;

interface Props {
  buffers: RenderBuffers;
}

export const Packets = forwardRef<THREE.InstancedMesh, Props>(function Packets({ buffers }, ref) {
  const mesh = useMemo(() => {
    const maxPackets = buffers.packetPos[0].length / 3;

    const geometry = new THREE.BufferGeometry();
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3),
    );
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geometry.setAttribute('aPrev', new THREE.InstancedBufferAttribute(buffers.packetPos[0], 3));
    geometry.setAttribute('aCurr', new THREE.InstancedBufferAttribute(buffers.packetPos[1], 3));
    geometry.setAttribute('aSize', new THREE.InstancedBufferAttribute(buffers.packetSize, 1));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uAlpha: { value: 0 },
        uWorldSize: { value: PACKET_WORLD_SIZE },
        uColor: { value: PACKET_COLOR },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const m = new THREE.InstancedMesh(geometry, material, maxPackets);
    m.count = buffers.packetCount;
    return m;
    // Deliberately empty deps: buffers is a stable object for the controller's
    // whole lifetime (§8.1) — its typed arrays are handed to the GPU by
    // reference and re-pointed (not recreated) by useSimFrame.ts on swap.
  }, []);

  useImperativeHandle(ref, () => mesh, [mesh]);

  return <primitive object={mesh} frustumCulled={false} />;
});
