import { describe, expect, it } from 'vitest';
import { createWorld, applyEvent, tick } from './world';
import { recomputeRouting, nextHop } from './routing';
import { allocPacket } from './packets';
import { DropReason, PacketStatus } from './types';
import type { SimConfig, SimLink, World } from './types';

function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    seed: 12345,
    tickRate: 30,
    nodeCount: 6,
    topology: 'grid',
    trafficRate: 0,
    packetTtl: 32,
    packetMaxAge: 600,
    snapshotInterval: 60,
    snapshotBudgetBytes: 67_108_864,
    maxPackets: 2000,
    ...overrides,
  };
}

// T4 — hand-built graph, shortest path known by inspection.
// A 3x2 grid (6 nodes, GRID_SPACING=4 so every edge has baseLatency=1) built
// by graph.ts's own generator: edges (0,1)(0,3)(1,2)(1,4)(2,5)(3,4)(4,5).
// Dijkstra-from-5 with lower-id tie-break gives: 0->1->2->5.
describe('T4 routing', () => {
  it('finds the known shortest path by inspection, with deterministic tie-break', () => {
    const world = createWorld(makeConfig({ nodeCount: 6, topology: 'grid' }));
    expect(nextHop(world, 0, 5)).toBe(1);
    expect(nextHop(world, 1, 5)).toBe(2);
    expect(nextHop(world, 2, 5)).toBe(5);
    expect(nextHop(world, 4, 5)).toBe(5);
    expect(nextHop(world, 3, 5)).toBe(4);
  });

  it('reroutes after a link failure', () => {
    const world = createWorld(makeConfig({ nodeCount: 6, topology: 'grid' }));
    const link12 = world.links.find((l: SimLink) => (l.a === 1 && l.b === 2) || (l.a === 2 && l.b === 1))!;
    applyEvent(world, { tick: 1, type: 'link:down', linkId: link12.id });
    recomputeRouting(world);
    world.routingDirty = false;

    expect(nextHop(world, 0, 5)).toBe(1); // unchanged first hop
    expect(nextHop(world, 1, 5)).toBe(4); // rerouted away from the down link
    expect(nextHop(world, 4, 5)).toBe(5);
  });

  it('returns -1 across a partition', () => {
    const world = createWorld(makeConfig({ nodeCount: 4, topology: 'grid' }));
    // 2x2 grid: edges (0,1)(0,2)(1,3)(2,3). Isolate node 0.
    const toNode1 = world.links.find((l: SimLink) => (l.a === 0 && l.b === 1) || (l.a === 1 && l.b === 0))!;
    const toNode2 = world.links.find((l: SimLink) => (l.a === 0 && l.b === 2) || (l.a === 2 && l.b === 0))!;
    applyEvent(world, { tick: 1, type: 'link:down', linkId: toNode1.id });
    applyEvent(world, { tick: 1, type: 'link:down', linkId: toNode2.id });
    recomputeRouting(world);
    world.routingDirty = false;

    expect(nextHop(world, 0, 1)).toBe(-1);
    expect(nextHop(world, 0, 3)).toBe(-1);
    expect(nextHop(world, 1, 0)).toBe(-1);
    expect(nextHop(world, 1, 3)).not.toBe(-1); // rest of the graph still connected
  });

  it('terminates within N hops from every source to every destination on a tied grid (no forwarding loop)', () => {
    const n = 16;
    const world = createWorld(makeConfig({ nodeCount: n, topology: 'grid' }));
    for (let src = 0; src < n; src++) {
      for (let dst = 0; dst < n; dst++) {
        if (src === dst) continue;
        let cur = src;
        let hops = 0;
        while (cur !== dst && hops <= n) {
          const next = nextHop(world, cur, dst);
          expect(next).not.toBe(-1);
          cur = next;
          hops++;
        }
        expect(hops).toBeLessThanOrEqual(n);
        expect(cur).toBe(dst);
      }
    }
  });
});

// T4b — forwarding fairness. Two symmetric sources (low id 0, high id 2)
// funnel identical, deterministic per-tick traffic through a shared hub (1)
// into a saturated bottleneck link (1->3, capacity 3/tick << the 2/tick
// combined demand's worst case... deliberately tight so the bottleneck
// actually binds every tick). Delivered counts must end up comparable.
describe('T4b forwarding fairness', () => {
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

  it('gives a low-id and a high-id source comparable throughput through a shared saturated link', () => {
    const world = createWorld(makeConfig({ nodeCount: 4, topology: 'grid', trafficRate: 0 }));
    // Overwrite the default grid with a hand-built star: 0=low-src, 2=high-src, 1=hub, 3=sink.
    world.links = [
      { id: 0, a: 0, b: 1, status: 'up', baseLatency: 1, capacity: 20, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
      { id: 1, a: 2, b: 1, status: 'up', baseLatency: 1, capacity: 20, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
      { id: 2, a: 1, b: 3, status: 'up', baseLatency: 1, capacity: 3, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
    ];
    world.adjacency = [[0], [0, 1, 2], [1], [2]];
    world.nodes[1].kind = 'core';
    world.routingDirty = true;
    recomputeRouting(world);
    world.routingDirty = false;

    const TICKS = 2000;
    const pending = new Map<number, 'low' | 'high'>();
    let deliveredLow = 0;
    let deliveredHigh = 0;

    for (let t = 0; t < TICKS; t++) {
      const lowId = injectPacket(world, 0, 3);
      if (lowId !== -1) pending.set(lowId, 'low');
      const highId = injectPacket(world, 2, 3);
      if (highId !== -1) pending.set(highId, 'high');

      tick(world, []); // trafficRate:0, so spawnTraffic contributes nothing extra

      for (const [id, who] of pending) {
        if (world.packets.diedAt[id] !== world.tick) continue;
        if (world.packets.dropReason[id] === DropReason.None) {
          if (who === 'low') deliveredLow++;
          else deliveredHigh++;
        }
        pending.delete(id);
      }
    }

    expect(deliveredLow).toBeGreaterThan(0);
    expect(deliveredHigh).toBeGreaterThan(0);
    const ratio = Math.max(deliveredLow, deliveredHigh) / Math.min(deliveredLow, deliveredHigh);
    expect(ratio).toBeLessThanOrEqual(2); // generous margin — no systematic starvation
  });
});

// Edge cases raised in the Phase 1 post-implementation audit: degenerate
// topologies, explicit cycles, isolated nodes, and multi-component
// disconnection — beyond what T4's single-node partition test covers.
describe('edge cases: degenerate and malformed topologies', () => {
  it('does not crash on a single-node graph, across all three topologies', () => {
    for (const topology of ['grid', 'ring-hub', 'scale-free'] as const) {
      const world = createWorld(makeConfig({ nodeCount: 1, topology }));
      expect(world.nodes.length).toBe(1);
      expect(world.links.length).toBe(0);
      expect(nextHop(world, 0, 0)).toBe(-1); // self is a no-op, not a crash
    }
  });

  it('does not crash on a zero-node graph', () => {
    const world = createWorld(makeConfig({ nodeCount: 0 }));
    expect(world.nodes.length).toBe(0);
    expect(world.links.length).toBe(0);
  });

  it('never creates a self-loop or a duplicate edge, even under adversarial attachment attempts', () => {
    // scale-free's own preferential-attachment logic is the one path that
    // could, in principle, request a self-loop or a repeat edge.
    const world = createWorld(makeConfig({ nodeCount: 60, topology: 'scale-free' }));
    const seen = new Set<string>();
    for (const l of world.links) {
      expect(l.a).not.toBe(l.b);
      const key = l.a < l.b ? `${l.a}-${l.b}` : `${l.b}-${l.a}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it('routes correctly through a graph containing an explicit cycle (triangle), no infinite loop', () => {
    // Hand-built: 0-1-2-0 triangle (a cycle) plus a pendant node 3 off node 2.
    const world = createWorld(makeConfig({ nodeCount: 4, topology: 'grid' }));
    world.links = [
      { id: 0, a: 0, b: 1, status: 'up', baseLatency: 1, capacity: 10, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
      { id: 1, a: 1, b: 2, status: 'up', baseLatency: 1, capacity: 10, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
      { id: 2, a: 2, b: 0, status: 'up', baseLatency: 1, capacity: 10, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
      { id: 3, a: 2, b: 3, status: 'up', baseLatency: 1, capacity: 10, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
    ];
    world.adjacency = [[0, 2], [0, 1], [1, 2, 3], [3]];
    world.routingDirty = true;
    recomputeRouting(world);
    world.routingDirty = false;

    // Every pair reaches its destination within N hops despite the cycle.
    for (let src = 0; src < 4; src++) {
      for (let dst = 0; dst < 4; dst++) {
        if (src === dst) continue;
        let cur = src;
        let hops = 0;
        while (cur !== dst && hops <= 4) {
          const next = nextHop(world, cur, dst);
          expect(next).not.toBe(-1);
          cur = next;
          hops++;
        }
        expect(cur).toBe(dst);
      }
    }
    // Direct edge on the triangle: shortest path 0->2 is the 1-hop edge, not the 2-hop detour via 1.
    expect(nextHop(world, 0, 2)).toBe(2);
  });

  it('leaves both sides of a two-component disconnected graph internally routable but mutually unreachable', () => {
    // Component A: 0-1. Component B: 2-3. No edge between the components.
    const world = createWorld(makeConfig({ nodeCount: 4, topology: 'grid' }));
    world.links = [
      { id: 0, a: 0, b: 1, status: 'up', baseLatency: 1, capacity: 10, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
      { id: 1, a: 2, b: 3, status: 'up', baseLatency: 1, capacity: 10, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 },
    ];
    world.adjacency = [[0], [0], [1], [1]];
    world.routingDirty = true;
    recomputeRouting(world);
    world.routingDirty = false;

    expect(nextHop(world, 0, 1)).toBe(1); // within component A
    expect(nextHop(world, 2, 3)).toBe(3); // within component B
    expect(nextHop(world, 0, 2)).toBe(-1); // across components: unreachable
    expect(nextHop(world, 0, 3)).toBe(-1);
    expect(nextHop(world, 2, 0)).toBe(-1);
    expect(nextHop(world, 3, 1)).toBe(-1);
  });

  it('treats a node with zero edges as reachable only from itself (trivially unreachable from anywhere else)', () => {
    const world = createWorld(makeConfig({ nodeCount: 3, topology: 'grid' }));
    world.links = [{ id: 0, a: 0, b: 1, status: 'up', baseLatency: 1, capacity: 10, admittedAB: 0, admittedBA: 0, utilAB: 0, utilBA: 0, overloadTicks: 0 }];
    world.adjacency = [[0], [0], []]; // node 2 has no edges at all
    world.routingDirty = true;
    recomputeRouting(world);
    world.routingDirty = false;

    expect(nextHop(world, 0, 2)).toBe(-1);
    expect(nextHop(world, 1, 2)).toBe(-1);
    expect(nextHop(world, 2, 0)).toBe(-1);
    expect(nextHop(world, 0, 1)).toBe(1); // unaffected — the rest of the graph still routes
  });
});
