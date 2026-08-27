import { statusPenalty } from './routing';
import { nextHop } from './routing';
import { DropReason, PacketStatus } from './types';
import type { LinkId, NodeId, PacketId, PacketPool, PacketView, World } from './types';

// Tunable feel constants (invariant §13.6) — one named block, revisited once
// rendering exists (Phase 4) per the RFC's own Risks note for this phase.
const NODE_CAPACITY_BY_KIND: Record<'core' | 'edge' | 'leaf', number> = { core: 64, edge: 32, leaf: 16 };
const UTIL_EMA_ALPHA = 0.1;
const STATS_LATENCY_EMA_ALPHA = 0.05;
// Overload cascade rule (§7.3, tick step 6) — simulation physics, lives here,
// never in chaos/. Named constants per §7.4/§12.3 Risks: generous margins so
// tuning doesn't churn T7.
// Exported (beyond §5.1's literal list, same pattern as flushLinkInFlight)
// so chaos.test.ts's T7 timing assertion reads the real constant rather than
// re-hardcoding it — a tuning change to M never silently desyncs the test.
export const CASCADE_UTIL_THRESHOLD = 0.95;
export const CASCADE_SUSTAIN_TICKS = 20; // M
export const CASCADE_DEGRADE_FACTOR = 0.5;
// Reused per-tick dequeue scratch buffer — sized above the largest
// NODE_CAPACITY_BY_KIND entry so no node's batch can overflow it. Module-level
// and reused every tick/every node: zero allocation on the steady-state path.
const DEQUEUE_SCRATCH = new Int32Array(256);

export function createPacketPool(capacity: number): PacketPool {
  return {
    capacity,
    highWater: 0,
    src: new Int32Array(capacity),
    dst: new Int32Array(capacity),
    status: new Uint8Array(capacity), // 0 = Pooled: correct initial state
    currentLink: new Int32Array(capacity).fill(-1),
    progressTicks: new Int32Array(capacity),
    fromNode: new Int32Array(capacity).fill(-1),
    hops: new Int32Array(capacity),
    ttl: new Int32Array(capacity),
    bornAt: new Int32Array(capacity),
    diedAt: new Int32Array(capacity).fill(-1),
    dropReason: new Uint8Array(capacity), // 0 = None: correct initial state
  };
}

export function allocPacket(world: World): PacketId | -1 {
  if (world.freeCount === 0) return -1;
  const id = world.freeList[--world.freeCount];
  if (id + 1 > world.packets.highWater) world.packets.highWater = id + 1;
  return id;
}

export function freePacket(world: World, id: PacketId): void {
  world.packets.status[id] = PacketStatus.Pooled;
  world.freeList[world.freeCount++] = id;
}

export function readPacket(pool: PacketPool, id: PacketId): PacketView {
  return {
    id,
    src: pool.src[id],
    dst: pool.dst[id],
    status: pool.status[id] as PacketView['status'],
    currentLink: pool.currentLink[id],
    progressTicks: pool.progressTicks[id],
    fromNode: pool.fromNode[id],
    hops: pool.hops[id],
    ttl: pool.ttl[id],
    bornAt: pool.bornAt[id],
    diedAt: pool.diedAt[id],
    dropReason: pool.dropReason[id] as PacketView['dropReason'],
  };
}

// Latency is a property of the LINK, not of a direction (§5.1). Degraded
// status doubles it, mirroring the routing-weight penalty in routing.ts.
export function effectiveLatency(world: World, link: LinkId): number {
  const l = world.links[link];
  return Math.max(1, l.baseLatency * statusPenalty(l.status));
}

// Drops every packet queued at `node`, freeing its pool slot. Called by
// applyEvent on node:fail (§5.2 failure semantics).
export function flushNodeQueue(world: World, node: NodeId): void {
  const n = world.nodes[node];
  const p = world.packets;
  for (let i = 0; i < n.queueCount; i++) {
    const id = n.queue[(n.queueHead + i) % n.queueCapacity];
    p.dropReason[id] = DropReason.NodeDown;
    p.diedAt[id] = world.tick;
    world.stats.queued--;
    world.stats.dropped++;
    freePacket(world, id);
  }
  n.queueHead = 0;
  n.queueCount = 0;
}

// Same treatment for in-flight packets on a link receiving link:down (§5.2).
// Not part of the §5.1 public surface — an internal helper wired from
// world.ts's applyEvent, kept here because it walks PacketPool columns.
export function flushLinkInFlight(world: World, link: LinkId): void {
  const p = world.packets;
  for (let id = 0; id < p.highWater; id++) {
    if (p.status[id] !== PacketStatus.InFlight || p.currentLink[id] !== link) continue;
    p.dropReason[id] = DropReason.NodeDown;
    p.diedAt[id] = world.tick;
    world.stats.inFlight--;
    world.stats.dropped++;
    freePacket(world, id);
  }
}

function findLink(world: World, a: NodeId, b: NodeId): LinkId {
  const links = world.adjacency[a];
  for (let i = 0; i < links.length; i++) {
    const l = world.links[links[i]];
    if (l.a === b || l.b === b) return l.id;
  }
  return -1;
}

function dropInFlight(world: World, id: PacketId, reason: DropReason): void {
  const p = world.packets;
  p.status[id] = PacketStatus.Dropped;
  p.dropReason[id] = reason;
  p.diedAt[id] = world.tick;
  world.stats.inFlight--;
  world.stats.dropped++;
  freePacket(world, id);
}

function dropQueued(world: World, id: PacketId, reason: DropReason): void {
  const p = world.packets;
  p.status[id] = PacketStatus.Dropped;
  p.dropReason[id] = reason;
  p.diedAt[id] = world.tick;
  world.stats.queued--;
  world.stats.dropped++;
  freePacket(world, id);
}

// queues -> admission -> movement -> arrival (§5.2 step 5). Node visit order
// rotates by tick (world.tick % N) to remove the low-id-always-wins fairness
// bias (§5.2, T4b) — a deterministic, tick-derived order, not a constant one.
export function stepPackets(world: World): void {
  const n = world.config.nodeCount;
  const p = world.packets;

  for (let i = 0; i < world.links.length; i++) {
    world.links[i].admittedAB = 0;
    world.links[i].admittedBA = 0;
  }

  for (let i = 0; i < n; i++) {
    const nodeId = (world.tick + i) % n;
    const node = world.nodes[nodeId];
    node.processedThisTick = 0;
    if (node.status !== 'up' || node.queueCount === 0) continue;

    const cap = Math.min(NODE_CAPACITY_BY_KIND[node.kind], node.queueCount, DEQUEUE_SCRATCH.length);
    let batch = 0;
    for (let k = 0; k < cap; k++) {
      DEQUEUE_SCRATCH[batch++] = node.queue[node.queueHead];
      node.queueHead = (node.queueHead + 1) % node.queueCapacity;
      node.queueCount--;
    }

    let processed = 0;
    for (let k = 0; k < batch; k++) {
      const id = DEQUEUE_SCRATCH[k];

      if (world.tick - p.bornAt[id] > world.config.packetMaxAge) {
        dropQueued(world, id, DropReason.Ttl);
        processed++;
        continue;
      }

      const dst = p.dst[id];
      const next = nextHop(world, nodeId, dst);
      if (next === -1) {
        dropQueued(world, id, DropReason.NoRoute);
        processed++;
        continue;
      }

      const linkId = findLink(world, nodeId, next);
      const link = world.links[linkId];
      const ab = link.a === nodeId;
      const admitted = ab ? link.admittedAB : link.admittedBA;
      if (admitted >= link.capacity) {
        // Stays queued (congestion): re-enqueue at the tail.
        node.queue[(node.queueHead + node.queueCount) % node.queueCapacity] = id;
        node.queueCount++;
        continue;
      }

      p.status[id] = PacketStatus.InFlight;
      p.currentLink[id] = linkId;
      p.fromNode[id] = nodeId;
      p.progressTicks[id] = 0;
      if (ab) link.admittedAB++;
      else link.admittedBA++;
      world.stats.queued--;
      world.stats.inFlight++;
      processed++;
    }
    node.processedThisTick = processed;
  }

  for (let id = 0; id < p.highWater; id++) {
    if (p.status[id] !== PacketStatus.InFlight) continue;
    p.progressTicks[id]++;
    const linkId = p.currentLink[id];
    const lat = effectiveLatency(world, linkId);
    if (p.progressTicks[id] < lat) continue;

    const link = world.links[linkId];
    const farNode = link.a === p.fromNode[id] ? link.b : link.a;
    p.hops[id]++;

    if (world.nodes[farNode].status === 'down') {
      dropInFlight(world, id, DropReason.NodeDown);
      continue;
    }
    if (farNode === p.dst[id]) {
      p.status[id] = PacketStatus.Delivered;
      p.diedAt[id] = world.tick;
      const latency = world.tick - p.bornAt[id];
      world.stats.avgLatencyTicks =
        world.stats.delivered === 0
          ? latency
          : STATS_LATENCY_EMA_ALPHA * latency + (1 - STATS_LATENCY_EMA_ALPHA) * world.stats.avgLatencyTicks;
      world.stats.inFlight--;
      world.stats.delivered++;
      freePacket(world, id);
      continue;
    }
    const farNodeObj = world.nodes[farNode];
    if (farNodeObj.queueCount >= farNodeObj.queueCapacity) {
      dropInFlight(world, id, DropReason.QueueFull);
      continue;
    }
    if (p.hops[id] >= p.ttl[id]) {
      dropInFlight(world, id, DropReason.Ttl);
      continue;
    }

    p.status[id] = PacketStatus.Queued;
    p.currentLink[id] = -1;
    farNodeObj.queue[(farNodeObj.queueHead + farNodeObj.queueCount) % farNodeObj.queueCapacity] = id;
    farNodeObj.queueCount++;
    world.stats.inFlight--;
    world.stats.queued++;
  }

  for (let i = 0; i < world.links.length; i++) {
    const link = world.links[i];
    const sampleAB = link.capacity > 0 ? link.admittedAB / link.capacity : 0;
    const sampleBA = link.capacity > 0 ? link.admittedBA / link.capacity : 0;
    link.utilAB = UTIL_EMA_ALPHA * sampleAB + (1 - UTIL_EMA_ALPHA) * link.utilAB;
    link.utilBA = UTIL_EMA_ALPHA * sampleBA + (1 - UTIL_EMA_ALPHA) * link.utilBA;
    applyCascadeRule(world, link);
  }
}

// Emergent, deterministic self-degrade under sustained saturation (§7.3): a
// link either direction of which exceeds CASCADE_UTIL_THRESHOLD for
// CASCADE_SUSTAIN_TICKS consecutive ticks flips to 'degraded' — capacity
// halved in BOTH directions (degradation is a property of the link, not one
// direction). Only a currently-'up' link is eligible, so an already-degraded
// link never re-triggers. routingDirty is picked up at the next tick's step 3.
function applyCascadeRule(world: World, link: World['links'][number]): void {
  if (link.status !== 'up') {
    link.overloadTicks = 0;
    return;
  }
  if (link.utilAB > CASCADE_UTIL_THRESHOLD || link.utilBA > CASCADE_UTIL_THRESHOLD) {
    link.overloadTicks++;
    if (link.overloadTicks >= CASCADE_SUSTAIN_TICKS) {
      link.status = 'degraded';
      link.capacity = Math.max(1, Math.round(link.capacity * CASCADE_DEGRADE_FACTOR));
      link.overloadTicks = 0;
      world.routingDirty = true;
    }
  } else {
    link.overloadTicks = 0;
  }
}
