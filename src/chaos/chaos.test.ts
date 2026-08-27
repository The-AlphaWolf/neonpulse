// T7 (§10, §12.3): vocabulary constructors produce events applyEvent
// consumes with visible effect; overload cascade self-degrades at exactly
// tick M; a crafted topology shows a >=2-deep cascade, hash-verified across
// two independent runs.
import { describe, expect, it } from 'vitest';
import { applyEvent, createWorld, tick } from '../sim/world';
import { recomputeRouting } from '../sim/routing';
import { hash, hashParts } from '../sim/hash';
import { allocPacket, CASCADE_DEGRADE_FACTOR, CASCADE_SUSTAIN_TICKS } from '../sim/packets';
import { DropReason, PacketStatus } from '../sim/types';
import type { SimConfig, World } from '../sim/types';
import { linkDegrade, linkDown, linkUp, nodeFail, nodeRecover, regionOutage, trafficBurst } from './chaosEvents';
import { IncidentDetector } from './incidents';
import { scenarios } from './scenarios';

function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    seed: 99,
    tickRate: 30,
    nodeCount: 6,
    topology: 'grid',
    trafficRate: 3,
    packetTtl: 32,
    packetMaxAge: 600,
    snapshotInterval: 60,
    snapshotBudgetBytes: 67_108_864,
    maxPackets: 2000,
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

describe('T7 chaos vocabulary', () => {
  it('nodeFail/nodeRecover produce visible node status effects', () => {
    const world = createWorld(makeConfig());
    for (const e of nodeFail(1, 2)) applyEvent(world, e);
    expect(world.nodes[2].status).toBe('down');
    for (const e of nodeRecover(2, 2)) applyEvent(world, e);
    expect(world.nodes[2].status).toBe('up');
  });

  it('linkDown/linkUp produce visible link status effects', () => {
    const world = createWorld(makeConfig());
    for (const e of linkDown(1, 0)) applyEvent(world, e);
    expect(world.links[0].status).toBe('down');
    for (const e of linkUp(2, 0)) applyEvent(world, e);
    expect(world.links[0].status).toBe('up');
  });

  it('linkDegrade produces a visible capacity reduction', () => {
    const world = createWorld(makeConfig());
    const before = world.links[0].capacity;
    for (const e of linkDegrade(1, 0, 0.5)) applyEvent(world, e);
    expect(world.links[0].status).toBe('degraded');
    expect(world.links[0].capacity).toBeLessThan(before);
  });

  it('trafficBurst produces a visible activeBursts entry', () => {
    const world = createWorld(makeConfig());
    for (const e of trafficBurst(1, 3, 5, 50)) applyEvent(world, e);
    expect(world.activeBursts).toHaveLength(1);
    expect(world.activeBursts[0]).toMatchObject({ srcRegion: 3, multiplier: 5 });
  });

  it('regionOutage expands to the expected node:fail + later node:recover event list', () => {
    const world = createWorld(makeConfig({ nodeCount: 9, topology: 'grid' }));
    const events = regionOutage(world, 5, 0, 1); // node 0 plus its direct grid neighbors
    const fails = events.filter((e) => e.type === 'node:fail');
    const recovers = events.filter((e) => e.type === 'node:recover');
    expect(fails.length).toBeGreaterThan(1); // node 0 plus at least one neighbor
    expect(fails.length).toBe(recovers.length);
    expect(fails.every((e) => e.tick === 5)).toBe(true);
    expect(recovers.every((e) => e.tick === recovers[0].tick)).toBe(true); // all recover at the same later tick
    expect(recovers[0].tick).toBeGreaterThan(fails[0].tick);
    // every failed node has a matching recover for the same nodeId
    const failedIds = new Set(fails.map((e) => (e as { nodeId: number }).nodeId));
    const recoveredIds = new Set(recovers.map((e) => (e as { nodeId: number }).nodeId));
    expect(recoveredIds).toEqual(failedIds);
  });

  it('regionOutage does not perturb world.rngState (reads topology only)', () => {
    const world = createWorld(makeConfig());
    const before = world.rngState;
    regionOutage(world, 1, 0, 2);
    expect(world.rngState).toBe(before);
  });
});

describe('T7 overload cascade rule', () => {
  it('self-degrades at exactly tick M (CASCADE_SUSTAIN_TICKS consecutive overloaded ticks)', () => {
    const world = createWorld(makeConfig({ nodeCount: 2, topology: 'grid', trafficRate: 0, maxPackets: 5000 }));
    const link = world.links[0];
    const CAP = 4;
    link.capacity = CAP;
    const originalCapacity = CAP;

    let firstOverloadTick = -1;
    let degradeTick = -1;
    for (let t = 1; t <= 500; t++) {
      for (let k = 0; k < CAP; k++) injectPacket(world, link.a, link.b);
      const wasUp = world.links[0].status === 'up';
      tick(world, []);
      if (firstOverloadTick === -1 && world.links[0].overloadTicks === 1) firstOverloadTick = t;
      if (wasUp && world.links[0].status === 'degraded') {
        degradeTick = t;
        break;
      }
    }

    expect(firstOverloadTick).toBeGreaterThan(0);
    expect(degradeTick).toBe(firstOverloadTick + CASCADE_SUSTAIN_TICKS - 1);
    expect(world.links[0].capacity).toBe(Math.max(1, Math.round(originalCapacity * CASCADE_DEGRADE_FACTOR)));
  });

  it('a crafted star topology shows a >=2-deep cascade, deterministically (hash-equal across two runs)', () => {
    // Hand-built star: hub (0) + 5 leaves (1..5), every spoke capacity 1.
    // Traffic is injected directly (organic spawnTraffic caps at one packet
    // per node per tick, too thin to saturate five spokes at once) — two
    // packets per leaf per tick from the hub guarantees a standing backlog
    // that saturates every spoke's admission every tick, deterministically.
    const config = makeConfig({ nodeCount: 6, topology: 'grid', trafficRate: 0, maxPackets: 8000 });

    function run(): World {
      const world = createWorld({ ...config });
      world.links = [1, 2, 3, 4, 5].map((leaf, i) => ({
        id: i,
        a: 0,
        b: leaf,
        status: 'up' as const,
        baseLatency: 1,
        capacity: 1,
        admittedAB: 0,
        admittedBA: 0,
        utilAB: 0,
        utilBA: 0,
        overloadTicks: 0,
      }));
      world.adjacency = [[0, 1, 2, 3, 4], [0], [1], [2], [3], [4]];
      world.nodes[0].kind = 'core';
      for (let i = 1; i <= 5; i++) world.nodes[i].kind = 'leaf';
      world.routingDirty = true;
      recomputeRouting(world);
      world.routingDirty = false;

      for (let t = 1; t <= 400; t++) {
        for (let leaf = 1; leaf <= 5; leaf++) {
          injectPacket(world, 0, leaf);
          injectPacket(world, 0, leaf);
        }
        tick(world, []);
      }
      return world;
    }

    const worldA = run();
    const worldB = run();
    expect(hash(worldA)).toBe(hash(worldB));

    const degraded = worldA.links.filter((l) => l.status === 'degraded');
    expect(degraded.length).toBeGreaterThanOrEqual(2);
  });
});

describe('T7 scenarios (§12.3 acceptance)', () => {
  function eventsByTick(events: ReturnType<(typeof scenarios)[number]['generate']>): Map<number, typeof events> {
    const map = new Map<number, typeof events>();
    for (const e of events) {
      const list = map.get(e.tick);
      if (list) list.push(e);
      else map.set(e.tick, [e]);
    }
    return map;
  }

  it('random-chaos with a fixed seed produces an identical event list every run', () => {
    const scenario = scenarios.find((s) => s.name === 'random-chaos')!;
    const config = { ...makeConfig(), nodeCount: 80 };
    const a = scenario.generate(config, 12345);
    const b = scenario.generate(config, 12345);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
  });

  it('cascade-primer reliably produces a cascade incident', () => {
    const scenario = scenarios.find((s) => s.name === 'cascade-primer')!;
    const config = makeConfig({ nodeCount: 60, topology: 'scale-free', trafficRate: 0, maxPackets: 4000, seed: 4242 });
    const world = createWorld(config);
    const detector = new IncidentDetector();
    const schedule = eventsByTick(scenario.generate(config, config.seed));

    detector.onTick(world);
    for (let t = 1; t <= 1000; t++) {
      tick(world, schedule.get(t) ?? []);
      detector.onTick(world);
    }

    expect(detector.incidents.some((i) => i.kind === 'cascade')).toBe(true);
  });

  it('scenario generation does not perturb world.rngState (all three named scenarios)', () => {
    const config = makeConfig();
    for (const scenario of scenarios) {
      const world = createWorld(config);
      const rngBefore = world.rngState;
      const hashBefore = hash(world);
      scenario.generate(config, 1);
      expect(world.rngState).toBe(rngBefore);
      expect(hash(world)).toBe(hashBefore);
    }
  });

  it('every named scenario replays deterministically when its events are actually ticked (all three, hash-verified)', () => {
    // random-chaos/cascade-primer's own tests exercise them individually
    // above (event-list identity; incident detection) but never confirm two
    // independently-created worlds actually TICKING that scenario's events
    // stay hash-identical — and rush-hour had no coverage at all. This closes
    // both: every named scenario, run through two fresh worlds, same seed.
    const config = makeConfig({ nodeCount: 40, topology: 'scale-free', trafficRate: 3, maxPackets: 3000 });
    const TOTAL_TICKS = 1200;
    const seed = 777;

    for (const scenario of scenarios) {
      const events = scenario.generate(config, seed);
      const schedule = eventsByTick(events);

      const worldA = createWorld({ ...config });
      const worldB = createWorld({ ...config });
      for (let t = 1; t <= TOTAL_TICKS; t++) {
        const scheduled = schedule.get(t) ?? [];
        tick(worldA, scheduled);
        tick(worldB, scheduled);
        if (t % 100 === 0) {
          expect(hashParts(worldA), `${scenario.name} diverged at tick ${t}`).toEqual(hashParts(worldB));
        }
      }
      expect(hash(worldA), `${scenario.name} final hash mismatch`).toBe(hash(worldB));
    }
  });
});
