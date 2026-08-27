import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorld, tick } from './world';
import { recomputeRouting } from './routing';
import { hash, hashParts } from './hash';
import { PacketStatus } from './types';
import type { SimConfig, SimEvent } from './types';

function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    seed: 42,
    tickRate: 30,
    nodeCount: 40,
    topology: 'scale-free',
    trafficRate: 6,
    packetTtl: 24,
    packetMaxAge: 600,
    snapshotInterval: 60,
    snapshotBudgetBytes: 67_108_864,
    maxPackets: 1000,
    ...overrides,
  };
}

// T1 — determinism, the keystone test. Same seed + same events => identical
// component hashes at every checkpoint, including a run with mid-stream events.
describe('T1 determinism', () => {
  it('produces identical hashParts across 2,000 ticks for two independently-created worlds', () => {
    const config = makeConfig();
    const worldA = createWorld({ ...config });
    const worldB = createWorld({ ...config });

    const eventsAt = (t: number): SimEvent[] => {
      if (t === 500) return [{ tick: t, type: 'node:fail', nodeId: 5 }];
      if (t === 900) return [{ tick: t, type: 'node:recover', nodeId: 5 }];
      if (t === 1200) return [{ tick: t, type: 'link:degrade', linkId: 0, factor: 0.5 }];
      if (t === 1600) return [{ tick: t, type: 'traffic:burst', srcRegion: 2, multiplier: 3, duration: 100 }];
      return [];
    };

    for (let t = 1; t <= 2000; t++) {
      tick(worldA, eventsAt(t));
      tick(worldB, eventsAt(t));
      if (t % 100 === 0) {
        expect(hashParts(worldA)).toEqual(hashParts(worldB));
      }
    }
  });

  it('localizes a deliberate single-packet mutation to the packets component only', () => {
    const world = createWorld(makeConfig());
    for (let t = 0; t < 50; t++) tick(world, []);
    const before = hashParts(world);

    const id = world.packets.status.findIndex((s) => s === PacketStatus.Queued || s === PacketStatus.InFlight);
    expect(id).toBeGreaterThanOrEqual(0);
    world.packets.hops[id] = world.packets.hops[id] + 1;

    const after = hashParts(world);
    expect(after.packets).not.toBe(before.packets);
    expect(after.meta).toBe(before.meta);
    expect(after.nodes).toBe(before.nodes);
    expect(after.links).toBe(before.links);
    expect(after.stats).toBe(before.stats);
  });
});

describe('hash() exclusions', () => {
  it('excludes routing — mutating it directly leaves the hash unchanged', () => {
    const world = createWorld(makeConfig());
    for (let t = 0; t < 20; t++) tick(world, []);
    const before = hash(world);
    world.routing[0] = 12345;
    world.routing[1] = -1;
    const after = hash(world);
    expect(after).toBe(before);
  });
});

// T10 — arithmetic restriction. graph.ts is the RFC-authorized exception for
// topology layout (§4.9: "Transcendentals ... permitted only in topology
// layout"); every other sim/ production file must contain none. Even the
// authorized file must never use log/atan2 — no exception covers those.
describe('T10 arithmetic restriction', () => {
  const FORBIDDEN = ['Math.sin', 'Math.cos', 'Math.pow', 'Math.exp', 'Math.log', 'Math.atan2'];
  const NEVER_PERMITTED = ['Math.log', 'Math.atan2'];
  const simDir = join(__dirname);

  function productionFiles(): string[] {
    return readdirSync(simDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  }

  // Match actual calls (name immediately followed by "(") — not the function
  // names appearing as plain text inside a comment explaining this very check.
  function callsOf(fn: string, src: string): boolean {
    return new RegExp(fn.replace('.', '\\.') + '\\(').test(src);
  }

  it('contains no transcendental outside graph.ts (the authorized topology-layout exception)', () => {
    for (const file of productionFiles()) {
      if (file === 'graph.ts') continue;
      const src = readFileSync(join(simDir, file), 'utf8');
      for (const fn of FORBIDDEN) {
        expect(callsOf(fn, src), `${file} must not call ${fn}`).toBe(false);
      }
    }
  });

  it('graph.ts never uses log/atan2, which no exception covers', () => {
    const src = readFileSync(join(simDir, 'graph.ts'), 'utf8');
    for (const fn of NEVER_PERMITTED) {
      expect(callsOf(fn, src), `graph.ts must not call ${fn}`).toBe(false);
    }
  });

  it('every baseLatency is an integer after createWorld, across all three topologies', () => {
    for (const topology of ['scale-free', 'ring-hub', 'grid'] as const) {
      const world = createWorld(makeConfig({ topology, nodeCount: 60 }));
      for (const link of world.links) {
        expect(Number.isInteger(link.baseLatency)).toBe(true);
      }
    }
  });
});

describe('structural guarantees', () => {
  it('rejects nodeCount above the Int16Array routing table limit', () => {
    expect(() => createWorld(makeConfig({ nodeCount: 32768 }))).toThrow();
  });

  it('uses an Int16Array for routing', () => {
    const world = createWorld(makeConfig());
    expect(world.routing).toBeInstanceOf(Int16Array);
  });

  it('never calls Array.prototype.shift in production sim/ code (ring buffers only)', () => {
    // Scoped to non-test files: this test file's own source necessarily
    // contains the literal string '.shift(' as part of the check itself.
    for (const file of readdirSync(join(__dirname)).filter((f: string) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const src = readFileSync(join(__dirname, file), 'utf8');
      expect(src.includes('.shift('), `${file} must not use .shift()`).toBe(false);
    }
  });

  it('never calls readPacket from a production (non-test) file', () => {
    for (const file of readdirSync(join(__dirname)).filter((f: string) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const src = readFileSync(join(__dirname, file), 'utf8');
      // allow the definition itself in packets.ts; forbid any *call* elsewhere
      const callSites = (src.match(/readPacket\(/g) ?? []).length;
      const isDefiningFile = file === 'packets.ts';
      expect(callSites, `${file} must not call readPacket() on a per-tick path`).toBe(isDefiningFile ? 1 : 0);
    }
  });
});

// Target-scale measurement (§1.4: 500 nodes, 2,000 links, 10,000 packet pool).
// Logged per TASKS.md — not a hard CI failure, machine-dependent. Values are
// transcribed into PHASE_1_REPORT.md by hand after this run.
describe('target-scale measurement', () => {
  it('completes 2,000 ticks and logs steady-state tick cost + routing sweep time', () => {
    const config = makeConfig({
      nodeCount: 500,
      topology: 'scale-free',
      maxPackets: 10_000,
      trafficRate: 200,
    });
    const world = createWorld(config);
    // eslint-disable-next-line no-console
    console.log(`[measurement] links generated: ${world.links.length} (target ~2000)`);

    // Warm up, then measure steady-state tick cost over a batch.
    for (let t = 0; t < 200; t++) tick(world, []);

    const sampleTicks = 200;
    const start = performance.now();
    for (let t = 0; t < sampleTicks; t++) tick(world, []);
    const elapsed = performance.now() - start;
    const perTickMs = elapsed / sampleTicks;
    // eslint-disable-next-line no-console
    console.log(`[measurement] steady-state tick cost: ${perTickMs.toFixed(3)} ms/tick (target <= 4ms)`);

    // Full remaining run to 2,000 ticks total.
    for (let t = 0; t < 2000 - 200 - sampleTicks; t++) tick(world, []);
    expect(world.tick).toBe(2000);

    // Routing sweep timing. recomputeRouting only ran once so far (inside
    // createWorld) vs. stepPackets's ~2,200 calls above — warm it up first so
    // the measurement reflects steady-state JIT-optimized cost, the same way
    // the tick cost above is measured after a warm-up batch, not cold.
    for (let i = 0; i < 20; i++) recomputeRouting(world);
    const routingStart = performance.now();
    const routingSamples = 20;
    for (let i = 0; i < routingSamples; i++) recomputeRouting(world);
    const routingMs = (performance.now() - routingStart) / routingSamples;
    // eslint-disable-next-line no-console
    console.log(`[measurement] full 500-destination routing sweep: ${routingMs.toFixed(3)} ms (expected ~5-10ms, >30ms flags a heap)`);

    const s = world.stats;
    expect(s.spawned).toBe(s.delivered + s.dropped + s.inFlight + s.queued);
  });
});
