import { describe, expect, it } from 'vitest';
import { allocPacket } from './packets';
import { recomputeRouting } from './routing';
import { hash, hashParts } from './hash';
import { deserialize, serialize } from './serialize';
import { createWorld, tick } from './world';
import type { SimConfig, SimEvent } from './types';

function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    seed: 7,
    tickRate: 30,
    nodeCount: 30,
    topology: 'scale-free',
    trafficRate: 5,
    packetTtl: 20,
    packetMaxAge: 600,
    snapshotInterval: 60,
    snapshotBudgetBytes: 67_108_864,
    maxPackets: 500,
    ...overrides,
  };
}

// T3 — serialization round-trip.
describe('T3 serialization', () => {
  it('round-trips to an identical hash after a chaos-laced run', () => {
    const config = makeConfig();
    const world = createWorld(config);
    const eventsAt = (t: number): SimEvent[] => {
      if (t === 40) return [{ tick: t, type: 'node:fail', nodeId: 3 }];
      if (t === 90) return [{ tick: t, type: 'link:degrade', linkId: 0, factor: 0.5 }];
      if (t === 130) return [{ tick: t, type: 'node:recover', nodeId: 3 }];
      return [];
    };
    for (let t = 1; t <= 200; t++) tick(world, eventsAt(t));

    const before = hash(world);
    const bytes = serialize(world);
    const restored = deserialize(bytes, config);
    expect(hash(restored)).toBe(before);
    expect(restored.tick).toBe(world.tick);
  });

  it('produces ticks-after-roundtrip identical to a never-serialized twin', () => {
    const config = makeConfig();
    const live = createWorld(config);
    const eventsAt = (t: number): SimEvent[] => {
      if (t === 40) return [{ tick: t, type: 'node:fail', nodeId: 3 }];
      if (t === 210) return [{ tick: t, type: 'node:recover', nodeId: 3 }];
      return [];
    };
    for (let t = 1; t <= 150; t++) tick(live, eventsAt(t));

    const restored = deserialize(serialize(live), config);

    for (let t = 151; t <= 400; t++) {
      tick(live, eventsAt(t));
      tick(restored, eventsAt(t));
      if (t % 25 === 0) expect(hashParts(restored)).toEqual(hashParts(live));
    }
  });

  it('omits routing, adjacency and config from the byte stream; restore rebuilds them', () => {
    const config = makeConfig();
    const world = createWorld(config);
    for (let t = 1; t <= 60; t++) tick(world, t === 20 ? [{ tick: t, type: 'node:fail', nodeId: 5 }] : []);

    const restored = deserialize(serialize(world), config);

    expect(restored.routingDirty).toBe(true);
    expect(restored.config).toBe(config); // reattached from the caller's copy, not decoded from bytes
    expect(restored.adjacency).toEqual(world.adjacency);

    // routing itself is a pure function of topology + status (both restored);
    // recomputing on both sides must agree exactly.
    recomputeRouting(world);
    recomputeRouting(restored);
    expect(Array.from(restored.routing)).toEqual(Array.from(world.routing));
  });

  it('restores freeList so the next allocation matches the never-serialized twin', () => {
    const config = makeConfig();
    const world = createWorld(config);
    for (let t = 1; t <= 80; t++) tick(world, []);

    const restored = deserialize(serialize(world), config);
    // The live stack's top-of-order is history-dependent (LIFO), not sorted —
    // round-tripping must reproduce it verbatim, not re-derive a fresh
    // ascending order from membership alone (§6.2).
    expect(Array.from(restored.freeList.slice(0, restored.freeCount))).toEqual(
      Array.from(world.freeList.slice(0, world.freeCount)),
    );
    expect(restored.freeCount).toBe(world.freeCount);

    const expected = allocPacket(world);
    const actual = allocPacket(restored);
    expect(actual).toBe(expected);
  });

  it('round-trips a nonzero SimLink.overloadTicks exactly, and preserves the identical future cascade tick', () => {
    // Phase 3 added SimLink.overloadTicks (cascade-rule state, §7.3). A field
    // that happens to stay 0 for a whole test run would round-trip "correctly"
    // even with an off-by-one column bug (0 === 0 either way) — this drives
    // it genuinely nonzero via real sustained saturation, mid-count, well
    // before it would flip the link to degraded, then proves the restored
    // twin degrades at EXACTLY the same future tick as a never-serialized one
    // continuing under identical load. That's a stronger check than field
    // equality alone: it proves the carried-over count actually drives
    // identical future behavior, not just that the byte made the trip.
    const config = makeConfig({ nodeCount: 2, topology: 'grid', trafficRate: 0, maxPackets: 5000 });
    const CAP = 4;
    // EMA warms up (~29 ticks before utilAB first crosses 0.95 at ALPHA=0.1),
    // then a handful of over-threshold ticks — comfortably short of
    // CASCADE_SUSTAIN_TICKS (20) more needed to actually degrade.
    const HALFWAY = 35;

    function inject(w: ReturnType<typeof createWorld>): void {
      const link = w.links[0];
      for (let k = 0; k < CAP; k++) {
        const id = allocPacket(w);
        const p = w.packets;
        p.src[id] = link.a;
        p.dst[id] = link.b;
        p.status[id] = 1; // Queued
        p.currentLink[id] = -1;
        p.fromNode[id] = link.a;
        p.ttl[id] = w.config.packetTtl;
        p.bornAt[id] = w.tick;
        p.diedAt[id] = -1;
        const node = w.nodes[link.a];
        node.queue[(node.queueHead + node.queueCount) % node.queueCapacity] = id;
        node.queueCount++;
      }
    }

    const live = createWorld(config);
    live.links[0].capacity = CAP;
    for (let t = 0; t < HALFWAY; t++) {
      inject(live);
      tick(live, []);
    }
    expect(live.links[0].overloadTicks).toBeGreaterThan(0);
    expect(live.links[0].status).toBe('up'); // not degraded yet — mid-count, the interesting case

    const restored = deserialize(serialize(live), config);
    expect(restored.links[0].overloadTicks).toBe(live.links[0].overloadTicks);
    expect(hash(restored)).toBe(hash(live));

    // Continue identical load on both — they must degrade on the SAME tick.
    let liveDegradeAt = -1;
    let restoredDegradeAt = -1;
    for (let t = 0; t < 50; t++) {
      inject(live);
      inject(restored);
      const liveWasUp = live.links[0].status === 'up';
      const restoredWasUp = restored.links[0].status === 'up';
      tick(live, []);
      tick(restored, []);
      if (liveWasUp && live.links[0].status === 'degraded') liveDegradeAt = t;
      if (restoredWasUp && restored.links[0].status === 'degraded') restoredDegradeAt = t;
    }
    expect(liveDegradeAt).toBeGreaterThanOrEqual(0);
    expect(restoredDegradeAt).toBe(liveDegradeAt);
  });

  it('rejects a corrupted format-version header', () => {
    const config = makeConfig();
    const world = createWorld(config);
    const bytes = serialize(world);
    const corrupted = bytes.slice();
    new DataView(corrupted.buffer).setUint32(0, 999, true);
    expect(() => deserialize(corrupted, config)).toThrow();
  });

  it('rejects a corrupted packet-field-count header', () => {
    const config = makeConfig();
    const world = createWorld(config);
    const bytes = serialize(world);
    const corrupted = bytes.slice();
    new DataView(corrupted.buffer).setUint32(4, 3, true);
    expect(() => deserialize(corrupted, config)).toThrow();
  });
});
