// §8.1: the sim/render boundary. The renderer MUST NOT touch `World` directly
// (render/ is lint-blocked from importing sim/ at all) — so the handful of
// STATIC per-node/per-link facts render/ needs just to build its geometry
// once (positions, link endpoints) have to cross here too, not only the
// per-tick dynamic columns §8.1 enumerates. Those fields are marked readonly
// below and written exactly once, by createRenderBuffers; fillBuffers never
// touches them again. See PHASE_4_REPORT.md for why this file adds them.
import { effectiveLatency } from '../sim/packets';
import { PacketStatus } from '../sim/types';
import type { NodeStatus, Tick, World } from '../sim/types';

export interface RenderBuffers {
  // Double-buffered: [previous tick, current tick]. Uploaded as the two
  // instanced attributes aPrev/aCurr; the lerp happens in the VERTEX SHADER.
  // Indices are POOL SLOT indices and stay slot-indexed — no compaction (§8.4).
  packetPos: [Float32Array, Float32Array]; // xyz × maxPackets
  packetSize: Float32Array; // per-slot size; 0 degenerates an inactive slot
  packetCount: number; // high-water mark = InstancedMesh.count, from PacketPool.highWater
  nodeStatus: Uint8Array; // enum per node
  nodeLoad: Float32Array; // queue fill 0..1
  linkUtil: Float32Array; // 0..1 × 2 per link — AB then BA
  tick: Tick;

  // Static topology, write-once — see file header.
  readonly nodeCount: number;
  readonly linkCount: number;
  readonly nodePos: Float32Array; // xyz per node, immutable after construction
  readonly linkNodeA: Int32Array; // per-link endpoint node id
  readonly linkNodeB: Int32Array; // per-link endpoint node id
}

const NODE_STATUS_ORDINAL: Record<NodeStatus, number> = { up: 0, down: 1, degraded: 2 };

// Called once by SimController at construction. Sizes every array from the
// world's fixed maxPackets/nodeCount/linkCount and fills the static fields;
// the dynamic fields start zeroed and are populated by the first fillBuffers.
export function createRenderBuffers(world: World): RenderBuffers {
  const nodeCount = world.nodes.length;
  const linkCount = world.links.length;
  const nodePos = new Float32Array(nodeCount * 3);
  for (let i = 0; i < nodeCount; i++) {
    const n = world.nodes[i];
    nodePos[i * 3] = n.x;
    nodePos[i * 3 + 1] = n.y;
    nodePos[i * 3 + 2] = n.z;
  }
  const linkNodeA = new Int32Array(linkCount);
  const linkNodeB = new Int32Array(linkCount);
  for (let i = 0; i < linkCount; i++) {
    linkNodeA[i] = world.links[i].a;
    linkNodeB[i] = world.links[i].b;
  }

  const maxPackets = world.packets.capacity;
  return {
    packetPos: [new Float32Array(maxPackets * 3), new Float32Array(maxPackets * 3)],
    packetSize: new Float32Array(maxPackets),
    packetCount: 0,
    nodeStatus: new Uint8Array(nodeCount),
    nodeLoad: new Float32Array(nodeCount),
    linkUtil: new Float32Array(linkCount * 2),
    tick: 0,
    nodeCount,
    linkCount,
    nodePos,
    linkNodeA,
    linkNodeB,
  };
}

// §8.1: swap, then write. The two packetPos arrays are never reallocated —
// only which one plays "prev" vs "curr" alternates, by pointer swap.
export function fillBuffers(world: World, buffers: RenderBuffers): void {
  const tmp = buffers.packetPos[0];
  buffers.packetPos[0] = buffers.packetPos[1];
  buffers.packetPos[1] = tmp;
  const curr = buffers.packetPos[1];

  const pool = world.packets;
  const hw = pool.highWater;
  for (let id = 0; id < hw; id++) {
    // Position is only defined while a packet is traversing a link — the
    // only case §8.1 specifies xyz for ("link endpoints, fromNode,
    // progressTicks / effectiveLatency"). Queued/pooled/terminal slots
    // degenerate to zero size, same as any other unoccupied slot; a node's
    // queue load is already visible via nodeLoad.
    if (pool.status[id] !== PacketStatus.InFlight) {
      buffers.packetSize[id] = 0;
      continue;
    }
    const linkId = pool.currentLink[id];
    const link = world.links[linkId];
    const from = pool.fromNode[id];
    const to = from === link.a ? link.b : link.a;
    const t = Math.min(1, pool.progressTicks[id] / effectiveLatency(world, linkId));
    const i3 = id * 3;
    const fx = buffers.nodePos[from * 3];
    const fy = buffers.nodePos[from * 3 + 1];
    const fz = buffers.nodePos[from * 3 + 2];
    const tx = buffers.nodePos[to * 3];
    const ty = buffers.nodePos[to * 3 + 1];
    const tz = buffers.nodePos[to * 3 + 2];
    curr[i3] = fx + (tx - fx) * t;
    curr[i3 + 1] = fy + (ty - fy) * t;
    curr[i3 + 2] = fz + (tz - fz) * t;
    buffers.packetSize[id] = 1;
  }
  buffers.packetCount = hw;

  for (let i = 0; i < world.nodes.length; i++) {
    const n = world.nodes[i];
    buffers.nodeStatus[i] = NODE_STATUS_ORDINAL[n.status];
    buffers.nodeLoad[i] = n.queueCapacity > 0 ? n.queueCount / n.queueCapacity : 0;
  }
  for (let i = 0; i < world.links.length; i++) {
    const link = world.links[i];
    buffers.linkUtil[i * 2] = link.utilAB;
    buffers.linkUtil[i * 2 + 1] = link.utilBA;
  }

  buffers.tick = world.tick;
}
