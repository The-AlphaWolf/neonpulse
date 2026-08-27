import { generateTopology, MAX_BASE_LATENCY } from './graph';
import { createPacketPool, flushLinkInFlight, flushNodeQueue, stepPackets } from './packets';
import { advanceRoutingStage, beginOrRestartRoutingStage, recomputeRouting } from './routing';
import { spawnTraffic } from './traffic';
import type { SimConfig, SimEvent, World } from './types';

export function createWorld(config: SimConfig): World {
  // §5.1: Int16Array routing table requires dense ids under 32,767.
  if (config.nodeCount > 32767) {
    throw new Error(`nodeCount ${config.nodeCount} exceeds the Int16Array routing table limit of 32767`);
  }

  const world: World = {
    config,
    tick: 0,
    rngState: config.seed >>> 0,
    nodes: [],
    links: [],
    adjacency: [],
    routing: new Int16Array(config.nodeCount * config.nodeCount),
    routingDirty: true,
    routingEverComputed: false,
    routingStage: null,
    packets: createPacketPool(config.maxPackets),
    freeList: new Int32Array(config.maxPackets),
    freeCount: config.maxPackets,
    activeBursts: [],
    stats: { spawned: 0, delivered: 0, dropped: 0, inFlight: 0, queued: 0, avgLatencyTicks: 0 },
  };

  // Descending init so the stack (pop-from-end) allocates ascending ids first —
  // matches the convention deserialize uses on restore (§6.2).
  for (let i = 0; i < config.maxPackets; i++) world.freeList[i] = config.maxPackets - 1 - i;

  generateTopology(config, world);

  // §5.1: maxWeight MUST be asserted small — the bucket queue's cost model
  // depends on it. graph.ts already clamps to MAX_BASE_LATENCY; this is
  // defense in depth against that invariant being loosened later.
  const maxWeight = MAX_BASE_LATENCY * 2; // × the largest status penalty (degraded)
  for (const link of world.links) {
    if (link.baseLatency * 2 > maxWeight) {
      throw new Error(`link ${link.id} baseLatency too large for the bucket queue's small-integer assumption`);
    }
  }

  recomputeRouting(world);
  world.routingDirty = false;
  world.routingEverComputed = true;

  return world;
}

// Applies one event's state change. Called ONLY from tick() step 0 (and from
// a future scenario preload, §5.1) — never mid-tick by the controller.
export function applyEvent(world: World, event: SimEvent): void {
  switch (event.type) {
    case 'node:fail': {
      const node = world.nodes[event.nodeId];
      node.status = 'down';
      flushNodeQueue(world, event.nodeId);
      world.routingDirty = true;
      break;
    }
    case 'node:recover': {
      world.nodes[event.nodeId].status = 'up';
      world.routingDirty = true;
      break;
    }
    case 'link:down': {
      const link = world.links[event.linkId];
      link.status = 'down';
      flushLinkInFlight(world, event.linkId);
      world.routingDirty = true;
      break;
    }
    case 'link:up': {
      world.links[event.linkId].status = 'up';
      world.routingDirty = true;
      break;
    }
    case 'link:degrade': {
      const link = world.links[event.linkId];
      link.status = 'degraded';
      link.capacity = Math.max(1, Math.round(link.capacity * event.factor));
      world.routingDirty = true;
      break;
    }
    case 'traffic:burst': {
      world.activeBursts.push({
        untilTick: event.tick + event.duration,
        srcRegion: event.srcRegion,
        multiplier: event.multiplier,
      });
      break;
    }
  }
}

// Advances exactly one tick. `events` are those scheduled for the tick being
// entered (world.tick + 1); applied before any simulation work (§5.2). Order
// IS the determinism contract — MUST NOT be reordered.
export function tick(world: World, events: SimEvent[]): void {
  // 0. external input, in log order — the only entry point into the sim.
  for (let i = 0; i < events.length; i++) applyEvent(world, events[i]);

  // 1.
  world.tick++;

  // 2. expire finished bursts — in-place compaction, no allocation.
  let w = 0;
  for (let r = 0; r < world.activeBursts.length; r++) {
    if (world.activeBursts[r].untilTick > world.tick) world.activeBursts[w++] = world.activeBursts[r];
  }
  world.activeBursts.length = w;

  // 3. §12.6: a World's very own first-ever recompute (fresh createWorld, or
  // the first dirty tick after a deserialize/seek) stays full and synchronous
  // — bounded, one-time, and required so a restored World's routing is
  // immediately complete (§6.2's "the first tick rebuilds routing identically
  // to the pre-serialization table", T3). Every later live topology event
  // stages instead, spreading the sweep to avoid the §11 item 5 stutter.
  if (world.routingDirty) {
    world.routingDirty = false;
    if (!world.routingEverComputed) {
      recomputeRouting(world);
      world.routingEverComputed = true;
    } else {
      beginOrRestartRoutingStage(world);
    }
  }
  if (world.routingStage) advanceRoutingStage(world);

  // 4.
  spawnTraffic(world);

  // 5 + 6: queues -> admission -> movement -> arrival, then EMA util update.
  stepPackets(world);

  // 7. stats.queued/inFlight/spawned/delivered/dropped/avgLatencyTicks are
  // maintained incrementally at each transition (traffic.ts, packets.ts) —
  // no separate batch recompute needed.
}
