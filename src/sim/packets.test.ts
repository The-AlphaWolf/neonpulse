import { describe, expect, it } from 'vitest';
import { createWorld, applyEvent, tick } from './world';
import { recomputeRouting } from './routing';
import { allocPacket } from './packets';
import { DropReason, PacketStatus } from './types';
import type { SimConfig, World } from './types';

function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    seed: 777,
    tickRate: 30,
    nodeCount: 20,
    topology: 'scale-free',
    trafficRate: 3,
    packetTtl: 32,
    packetMaxAge: 600,
    snapshotInterval: 60,
    snapshotBudgetBytes: 67_108_864,
    maxPackets: 500,
    ...overrides,
  };
}

function injectPacket(world: World, src: number, dst: number): number {
  const id = allocPacket(world);
  if (id === -1) return -1;
  const p = world.packets;
  p.src[id] = src;
  p.dst[id] = dst;
  p.status[id] = PacketStatus.Queued;
  p.currentLink[id] = -1;
  p.progressTicks[id] = 0;
  p.fromNode[id] = src;
  p.hops[id] = 0;
  p.ttl[id] = world.config.packetTtl;
  p.bornAt[id] = world.tick;
  p.diedAt[id] = -1;
  p.dropReason[id] = DropReason.None;
  const node = world.nodes[src];
  node.queue[(node.queueHead + node.queueCount) % node.queueCapacity] = id;
  node.queueCount++;
  world.stats.spawned++;
  world.stats.queued++;
  return id;
}

// T5 — packet conservation.
describe('T5 packet conservation', () => {
  it('holds spawned === delivered + dropped + inFlight + queued under congestion and failures', () => {
    const world = createWorld(makeConfig({ nodeCount: 20, trafficRate: 4 }));
    for (let t = 0; t < 800; t++) {
      const events =
        t === 200 ? [{ tick: world.tick + 1, type: 'node:fail' as const, nodeId: 3 }] :
        t === 400 ? [{ tick: world.tick + 1, type: 'link:degrade' as const, linkId: 0, factor: 0.5 }] :
        [];
      tick(world, events);
      const s = world.stats;
      expect(s.spawned).toBe(s.delivered + s.dropped + s.inFlight + s.queued);
    }
  });

  it("checks stats.queued against a full ring walk of every node (not the status column, which could share a bug)", () => {
    const world = createWorld(makeConfig({ nodeCount: 20, trafficRate: 4 }));
    for (let t = 0; t < 300; t++) tick(world, []);

    // A literal walk of every node's ring buffer contents — independent of
    // both stats.queued's increment/decrement bookkeeping AND of
    // packets.status, either of which a bug could desync on its own without
    // this check catching it if it only re-read one of those two.
    let walked = 0;
    for (const node of world.nodes) {
      for (let i = 0; i < node.queueCount; i++) {
        const id = node.queue[(node.queueHead + i) % node.queueCapacity];
        expect(world.packets.status[id]).toBe(PacketStatus.Queued); // ring contents agree with status too
        walked++;
      }
    }
    expect(walked).toBe(world.stats.queued);
  });
});

// T5b — pool liveness.
describe('T5b pool liveness', () => {
  it('stabilizes free slots above zero over 5,000 ticks with a permanently stalled queue, and fires ttl drops', () => {
    const world = createWorld(
      makeConfig({ nodeCount: 6, topology: 'grid', trafficRate: 6, maxPackets: 120, packetMaxAge: 40, packetTtl: 5 }),
    );
    // Cripple every link so admission can't keep up with spawn — queues stall permanently.
    for (const link of world.links) link.capacity = 1;

    let ageDrops = 0;
    let minFreeCount = Infinity;
    for (let t = 0; t < 5000; t++) {
      tick(world, []);
      minFreeCount = Math.min(minFreeCount, world.freeCount);
      for (let id = 0; id < world.packets.highWater; id++) {
        if (world.packets.diedAt[id] !== world.tick) continue;
        if (world.packets.dropReason[id] !== DropReason.Ttl) continue;
        const age = world.packets.diedAt[id] - world.packets.bornAt[id];
        if (age > world.config.packetMaxAge) ageDrops++;
      }
    }

    expect(world.freeCount).toBeGreaterThan(0);
    expect(minFreeCount).toBeGreaterThanOrEqual(0);
    expect(ageDrops).toBeGreaterThan(0); // the age backstop actually fired under permanent stall
  });

  it('returns every slot to the pool when a node with a non-empty queue fails', () => {
    const world = createWorld(makeConfig({ nodeCount: 10, topology: 'grid', trafficRate: 5, maxPackets: 200 }));
    for (const link of world.links) link.capacity = 1; // force queues to build up
    for (let t = 0; t < 20; t++) tick(world, []);

    const target = world.nodes.find((n) => n.queueCount > 0);
    expect(target).toBeDefined();
    const queuedHere = target!.queueCount;
    const freeBefore = world.freeCount;

    applyEvent(world, { tick: world.tick + 1, type: 'node:fail', nodeId: target!.id });

    expect(target!.queueCount).toBe(0);
    expect(world.freeCount).toBe(freeBefore + queuedHere);
  });
});

// Guards against packetMaxAge tuned too low (§ risk).
describe('healthy traffic', () => {
  it('produces zero age-based drops', () => {
    const world = createWorld(makeConfig({ nodeCount: 20, trafficRate: 2, packetMaxAge: 600, packetTtl: 32 }));
    let ageDrops = 0;
    for (let t = 0; t < 1000; t++) {
      tick(world, []);
      for (let id = 0; id < world.packets.highWater; id++) {
        if (world.packets.diedAt[id] !== world.tick) continue;
        if (world.packets.dropReason[id] !== DropReason.Ttl) continue;
        const age = world.packets.diedAt[id] - world.packets.bornAt[id];
        if (age > world.config.packetMaxAge) ageDrops++;
      }
    }
    expect(ageDrops).toBe(0);
  });
});

// T6 — congestion.
describe('T6 congestion', () => {
  it('grows the source queue and raises delivery latency on a saturated link', () => {
    const world = createWorld(makeConfig({ nodeCount: 2, topology: 'grid', trafficRate: 0, maxPackets: 300 }));
    for (const link of world.links) link.capacity = 1;

    const early: number[] = [];
    const late: number[] = [];
    for (let t = 0; t < 40; t++) {
      for (let k = 0; k < 10; k++) injectPacket(world, 0, 1);
      tick(world, []);
      if (t < 5) early.push(world.nodes[0].queueCount);
      if (t >= 30) late.push(world.nodes[0].queueCount);
    }

    const avgEarly = early.reduce((a, b) => a + b, 0) / early.length;
    const avgLate = late.reduce((a, b) => a + b, 0) / late.length;
    expect(avgLate).toBeGreaterThan(avgEarly); // queue grows under sustained oversubscription
    expect(world.stats.avgLatencyTicks).toBeGreaterThan(0);
  });

  it('produces queue-full drops when an intermediate hop saturates', () => {
    // Chain A(0) -> B(1) -> C(2). A->B is generous; B->C is the 1/tick bottleneck,
    // so packets pile up in B's queue (B is not their destination) until it overflows.
    const world = createWorld(makeConfig({ nodeCount: 3, topology: 'grid', trafficRate: 0, maxPackets: 400 }));
    world.links = [
      { id: 0, a: 0, b: 1, status: 'up', baseLatency: 1, capacity: 20, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
      { id: 1, a: 1, b: 2, status: 'up', baseLatency: 1, capacity: 1, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
    ];
    world.adjacency = [[0], [0, 1], [1]];
    world.nodes[1].kind = 'core'; // generous dequeue budget at B — the link, not the node, is the bottleneck
    world.routingDirty = true;
    recomputeRouting(world);
    world.routingDirty = false;

    let queueFullDrops = 0;
    for (let t = 0; t < 60; t++) {
      for (let k = 0; k < 10; k++) injectPacket(world, 0, 2);
      tick(world, []);
      for (let id = 0; id < world.packets.highWater; id++) {
        if (world.packets.diedAt[id] === world.tick && world.packets.dropReason[id] === DropReason.QueueFull) {
          queueFullDrops++;
        }
      }
    }
    expect(queueFullDrops).toBeGreaterThan(0);
  });

  it('keeps B->A admission and utilBA unaffected while saturating A->B only', () => {
    const world = createWorld(makeConfig({ nodeCount: 2, topology: 'grid', trafficRate: 0, maxPackets: 300 }));
    const link = world.links[0];
    link.capacity = 1;

    for (let t = 0; t < 30; t++) {
      for (let k = 0; k < 10; k++) injectPacket(world, link.a, link.b); // A -> B only
      tick(world, []);
    }

    const utilBA = link.a === 0 ? link.utilBA : link.utilAB;
    const admittedBA = link.a === 0 ? link.admittedBA : link.admittedAB;
    expect(utilBA).toBe(0);
    expect(admittedBA).toBe(0);
  });

  it('delivers a link of integer latency L in exactly L ticks, not L+1', () => {
    for (const L of [1, 2, 3, 5]) {
      const world = createWorld(makeConfig({ nodeCount: 2, topology: 'grid', trafficRate: 0, maxPackets: 50 }));
      world.links[0].baseLatency = L;
      world.links[0].capacity = 50;

      injectPacket(world, 0, 1);
      let calls = 0;
      let delivered = false;
      while (calls < L + 5 && !delivered) {
        tick(world, []);
        calls++;
        if (world.stats.delivered > 0) delivered = true;
      }
      expect(delivered).toBe(true);
      expect(calls).toBe(L);
    }
  });
});
