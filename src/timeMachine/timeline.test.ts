import { describe, expect, it } from 'vitest';
import { hash, hashParts } from '../sim/hash';
import { STAGED_DESTS_PER_TICK } from '../sim/routing';
import { createWorld, tick } from '../sim/world';
import type { SimConfig, SimEvent, World } from '../sim/types';
import { EventLog } from './eventLog';
import { SnapshotStore } from './snapshots';
import { Timeline } from './timeline';

function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    seed: 11,
    tickRate: 30,
    nodeCount: 25,
    topology: 'scale-free',
    trafficRate: 5,
    packetTtl: 20,
    packetMaxAge: 600,
    snapshotInterval: 10, // small K so a short test run still crosses several bands
    snapshotBudgetBytes: 67_108_864,
    maxPackets: 400,
    ...overrides,
  };
}

// Drives a world + log + timeline exactly the way SimController's live loop
// will (Phase 4): eventsAt(world.tick+1) -> tick() -> timeline.onTick(). Kept
// here rather than in engine/ since that module doesn't exist yet.
function driveOneTick(world: World, log: EventLog, timeline: Timeline): void {
  const events = log.eventsAt(world.tick + 1);
  tick(world, events as SimEvent[]);
  timeline.onTick(world);
}

describe('T2 replay equivalence', () => {
  it('restores a hash equal to the recorded hash at >=10 assorted ticks, including 0 and the last', () => {
    const config = makeConfig();
    const world = createWorld(config);
    const log = new EventLog();
    const snapshots = new SnapshotStore(config.snapshotBudgetBytes);
    const timeline = new Timeline(log, snapshots);
    snapshots.capture(world); // pinned tick-0, per the fixed initialization order (§12.4)

    log.append({ tick: 60, type: 'node:fail', nodeId: 3 });
    log.append({ tick: 200, type: 'link:degrade', linkId: 0, factor: 0.5 });
    log.append({ tick: 400, type: 'node:recover', nodeId: 3 });
    log.append({ tick: 900, type: 'traffic:burst', srcRegion: 1, multiplier: 3, duration: 100 });
    log.append({ tick: 1200, type: 'link:up', linkId: 0 });

    const TOTAL_TICKS = 1500;
    const recordedHash = new Map<number, number>();
    recordedHash.set(0, hash(world));
    for (let t = 1; t <= TOTAL_TICKS; t++) {
      driveOneTick(world, log, timeline);
      recordedHash.set(t, hash(world));
    }

    const targets = [0, 1, 59, 60, 61, 300, 599, 987, 1200, 1499, TOTAL_TICKS];
    expect(targets.length).toBeGreaterThanOrEqual(10);
    for (const target of targets) {
      const restored = timeline.seek(target);
      expect(restored.tick).toBe(target);
      expect(hash(restored)).toBe(recordedHash.get(target));
    }
  });

  // The case above cannot reach this one: at nodeCount 25 a staged recompute
  // (STAGED_DESTS_PER_TICK = 100) finishes inside a single tick, so the staged
  // and full-synchronous paths are indistinguishable there. Staging only spans
  // multiple ticks once nodeCount exceeds STAGED_DESTS_PER_TICK, and only then
  // does it matter that a restored World takes the SAME branch the live run
  // took. A topology event landing on the first replayed tick is the exact
  // alignment that catches it (see the note in Timeline.seek).
  it('replays a topology event landing on the first replayed tick, with staging spanning several ticks', () => {
    const config = makeConfig({ nodeCount: 150, trafficRate: 20, maxPackets: 4000, snapshotInterval: 50 });
    expect(config.nodeCount).toBeGreaterThan(STAGED_DESTS_PER_TICK); // else staging is degenerate
    const world = createWorld(config);
    const log = new EventLog();
    const snapshots = new SnapshotStore(config.snapshotBudgetBytes);
    const timeline = new Timeline(log, snapshots);
    snapshots.capture(world);

    // Tick 51 = the snapshot at tick 50, plus one.
    log.append({ tick: 51, type: 'node:fail', nodeId: 7 });

    const recordedHash = new Map<number, number>();
    for (let t = 1; t <= 80; t++) {
      driveOneTick(world, log, timeline);
      recordedHash.set(t, hash(world));
    }

    for (const target of [51, 52, 53, 60, 80]) {
      const restored = timeline.seek(target);
      expect(restored.tick).toBe(target);
      expect(hash(restored), `replay diverged at tick ${target}`).toBe(recordedHash.get(target));
    }
  });
});

describe('T2b live/replay event parity', () => {
  it('produces per-tick-identical hashes when replaying events injected at arbitrary live moments', () => {
    const config = makeConfig();
    const world = createWorld(config);
    const log = new EventLog();
    const snapshots = new SnapshotStore(config.snapshotBudgetBytes);
    const timeline = new Timeline(log, snapshots);
    snapshots.capture(world);

    // Deliberately not a multiple of K (10) so nearestAtOrBefore lands on a
    // snapshot short of the target and the observer actually has ticks to walk.
    const TOTAL_TICKS = 803;
    const liveHashParts = new Map<number, unknown>();
    liveHashParts.set(0, hashParts(world));
    for (let t = 1; t <= TOTAL_TICKS; t++) {
      // Inject "at arbitrary live moments" — i.e. while world.tick is t-1,
      // schedule something for a genuinely future tick, exactly like a chaos
      // button click between ticks.
      if (t === 51) log.append({ tick: t + 40, type: 'node:fail', nodeId: 7 });
      if (t === 300) log.append({ tick: t + 5, type: 'link:degrade', linkId: 2, factor: 0.5 });
      if (t === 500) log.append({ tick: t + 1, type: 'traffic:burst', srcRegion: 4, multiplier: 2, duration: 50 });
      driveOneTick(world, log, timeline);
      liveHashParts.set(t, hashParts(world));
    }

    // Per-tick parity, not just the endpoint: nearestAtOrBefore(TOTAL_TICKS)
    // may land on any snapshot in the ladder, so the replay's observed range
    // can start anywhere at or before TOTAL_TICKS — look each one up by its
    // own tick rather than assuming replay always starts from tick 0.
    let observedCount = 0;
    const replayed = timeline.seek(TOTAL_TICKS, (w) => {
      expect(hashParts(w)).toEqual(liveHashParts.get(w.tick));
      observedCount++;
    });
    expect(replayed.tick).toBe(TOTAL_TICKS);
    expect(hashParts(replayed)).toEqual(liveHashParts.get(TOTAL_TICKS));
    expect(observedCount).toBeGreaterThan(0);
  });

  it('throws when appending at or before the log-tracked current tick', () => {
    const config = makeConfig();
    const world = createWorld(config);
    const log = new EventLog();
    const snapshots = new SnapshotStore(config.snapshotBudgetBytes);
    const timeline = new Timeline(log, snapshots);
    snapshots.capture(world);

    for (let t = 1; t <= 50; t++) driveOneTick(world, log, timeline);
    expect(world.tick).toBe(50);

    expect(() => log.append({ tick: 50, type: 'node:fail', nodeId: 1 })).toThrow();
    expect(() => log.append({ tick: 10, type: 'node:fail', nodeId: 1 })).toThrow();
    expect(() => log.append({ tick: 51, type: 'node:fail', nodeId: 1 })).not.toThrow();
  });

  it('allocates nothing extra for a tick with no scheduled events (shared frozen empty array)', () => {
    const log = new EventLog();
    const a = log.eventsAt(5);
    const b = log.eventsAt(5);
    const c = log.eventsAt(6);
    expect(a).toBe(b); // same reference — no per-call allocation
    expect(a).toBe(c); // same shared instance regardless of tick
    expect(Object.isFrozen(a)).toBe(true);
    expect(a.length).toBe(0);
  });
});

describe('band retention and windowStart', () => {
  it('reports fastWindowStart/windowStart consistent with nearestAtOrBefore, and never evicts tick 0', () => {
    const config = makeConfig({ snapshotInterval: 5 });
    const world = createWorld(config);
    const log = new EventLog();
    const snapshots = new SnapshotStore(2_000_000); // small-ish but generous for this short run
    const timeline = new Timeline(log, snapshots);
    snapshots.capture(world);

    for (let t = 1; t <= 600; t++) driveOneTick(world, log, timeline);

    expect(snapshots.bytesUsed()).toBeLessThanOrEqual(2_000_000);
    // Tick-0 is always retrievable, budget or bands notwithstanding.
    expect(snapshots.nearestAtOrBefore(0)!.tick).toBe(0);
    // windowStart() covers the whole retained ladder (bands A/B/C); fastWindowStart()
    // covers only band A, so it can never be older than the overall floor.
    expect(snapshots.fastWindowStart()).toBeGreaterThanOrEqual(snapshots.windowStart());
  });

  it('actually promotes snapshots through the A -> B -> C ladder and keeps them seekable', () => {
    // Long enough at K=5 to force real band-B and band-C population, not just
    // band-A churn — the previous test only ran 600 ticks (band A only).
    const config = makeConfig({ snapshotInterval: 5 });
    const world = createWorld(config);
    const log = new EventLog();
    const snapshots = new SnapshotStore(50_000_000);
    const timeline = new Timeline(log, snapshots);
    snapshots.capture(world);

    const liveHashParts = new Map<number, unknown>();
    liveHashParts.set(0, hashParts(world));
    const TOTAL_TICKS = 2000;
    const windowStartSamples: number[] = [];
    for (let t = 1; t <= TOTAL_TICKS; t++) {
      driveOneTick(world, log, timeline);
      liveHashParts.set(t, hashParts(world));
      if (t % 100 === 0) windowStartSamples.push(snapshots.windowStart());
    }

    // windowStart() must have advanced well past 0 — proof that band-A-only
    // eviction actually promoted something into band B (and, per the probed
    // ladder math at K=5, into band C too: 16K=80 is itself a 4K=20 boundary).
    const windowStart = snapshots.windowStart();
    expect(windowStart).toBeGreaterThan(0);
    expect(snapshots.fastWindowStart()).toBeGreaterThan(windowStart);

    // windowStart() only ever moves forward as older snapshots drop, never
    // backward — sampled every 100 ticks across the whole run.
    for (let i = 1; i < windowStartSamples.length; i++) {
      expect(windowStartSamples[i]).toBeGreaterThanOrEqual(windowStartSamples[i - 1]);
    }
    expect(windowStartSamples[windowStartSamples.length - 1]).toBe(windowStart);

    // The oldest surviving snapshot is directly retrievable (no fallback to
    // tick 0), and replaying to its own tick costs zero extra ticks.
    const atFloor = timeline.seek(windowStart);
    expect(atFloor.tick).toBe(windowStart);
    expect(hashParts(atFloor)).toEqual(liveHashParts.get(windowStart));

    // One tick older than the floor is NOT covered by any band (windowStart()
    // is the oldest one that survived) — nearestAtOrBefore must fall back to
    // the pinned tick-0 snapshot and replay the full distance. This is the
    // acceptance criterion "seeks older than windowStart() replay from the
    // pinned tick-0 snapshot", verified for actual hash correctness, not just
    // that it doesn't throw.
    expect(windowStart).toBeGreaterThan(0); // otherwise there's no "older" tick to test
    const belowFloor = timeline.seek(windowStart - 1);
    expect(belowFloor.tick).toBe(windowStart - 1);
    expect(hashParts(belowFloor)).toEqual(liveHashParts.get(windowStart - 1));

    // A tick inside band A's fast region is also still correct.
    const fastTarget = snapshots.fastWindowStart();
    const atFast = timeline.seek(fastTarget);
    expect(hashParts(atFast)).toEqual(liveHashParts.get(fastTarget));
  });
});

describe('EventLog.eventsInRange', () => {
  it('returns every scheduled event within [from, to], in tick order', () => {
    const log = new EventLog();
    log.append({ tick: 10, type: 'node:fail', nodeId: 1 });
    log.append({ tick: 15, type: 'node:recover', nodeId: 1 });
    log.append({ tick: 15, type: 'link:down', linkId: 0 }); // same tick, second event
    log.append({ tick: 30, type: 'link:up', linkId: 0 }); // outside the queried range

    const events = log.eventsInRange(10, 20);
    expect(events).toEqual([
      { tick: 10, type: 'node:fail', nodeId: 1 },
      { tick: 15, type: 'node:recover', nodeId: 1 },
      { tick: 15, type: 'link:down', linkId: 0 },
    ]);
  });

  it('returns an empty array over a range with nothing scheduled', () => {
    const log = new EventLog();
    log.append({ tick: 100, type: 'node:fail', nodeId: 1 });
    expect(log.eventsInRange(1, 50)).toEqual([]);
  });
});

describe('branching semantics (§6.4)', () => {
  it('seeking back then injecting truncates the future, and the branch is itself deterministic', () => {
    const config = makeConfig();

    function buildDriven(): { world: World; log: EventLog; snapshots: SnapshotStore; timeline: Timeline } {
      const world = createWorld(config);
      const log = new EventLog();
      const snapshots = new SnapshotStore(config.snapshotBudgetBytes);
      const timeline = new Timeline(log, snapshots);
      snapshots.capture(world);
      return { world, log, snapshots, timeline };
    }

    const a = buildDriven();
    a.log.append({ tick: 100, type: 'node:fail', nodeId: 2 });
    a.log.append({ tick: 500, type: 'node:recover', nodeId: 2 }); // will be truncated away
    for (let t = 1; t <= 300; t++) driveOneTick(a.world, a.log, a.timeline);

    // Branch at tick 200: rewind, discard the future, inject something new.
    const branchedWorld = a.timeline.seek(200);
    a.log.truncateAfter(200);
    a.snapshots.truncateAfter(200);
    expect(a.log.eventsAt(500).length).toBe(0); // the old node:recover is gone
    a.log.append({ tick: 201, type: 'link:down', linkId: 1 });

    for (let t = 201; t <= 350; t++) {
      const events = a.log.eventsAt(branchedWorld.tick + 1);
      tick(branchedWorld, events as SimEvent[]);
      a.timeline.onTick(branchedWorld);
    }
    const branchEndHash = hashParts(branchedWorld);

    // Re-derive the identical branch independently and confirm it reproduces
    // the same history — the branched timeline is itself deterministic.
    const b = buildDriven();
    b.log.append({ tick: 100, type: 'node:fail', nodeId: 2 });
    b.log.append({ tick: 500, type: 'node:recover', nodeId: 2 });
    for (let t = 1; t <= 300; t++) driveOneTick(b.world, b.log, b.timeline);
    const branchedB = b.timeline.seek(200);
    b.log.truncateAfter(200);
    b.snapshots.truncateAfter(200);
    b.log.append({ tick: 201, type: 'link:down', linkId: 1 });
    for (let t = 201; t <= 350; t++) {
      const events = b.log.eventsAt(branchedB.tick + 1);
      tick(branchedB, events as SimEvent[]);
      b.timeline.onTick(branchedB);
    }

    expect(hashParts(branchedB)).toEqual(branchEndHash);
    // The truncated node:recover (originally scheduled for tick 500) never
    // fires in the branch — node 2 stays down instead of recovering, and the
    // branch's own injected event (link 1 down) took effect. Confirms the
    // future genuinely diverged rather than merely re-replaying the old log.
    expect(branchedWorld.nodes[2].status).toBe('down');
    expect(branchedWorld.links[1].status).toBe('down');
  });
});

// Target-scale measurement (§1.4: 500 nodes, 2,000 links, 10,000-packet pool).
// Logged per TASKS.md — not a hard CI failure, machine-dependent — but with
// generous sanity bounds so a real regression still fails the suite. K is
// re-derived here from a fresh tick-cost measurement on this machine, mirroring
// how Phase 1 recorded its own number rather than trusting a stale one.
describe('target-scale measurement', () => {
  it('measures K, snapshot size, capture time and band-A seek time at target scale', () => {
    const baseConfig: SimConfig = {
      seed: 99,
      tickRate: 30,
      nodeCount: 500,
      topology: 'scale-free',
      trafficRate: 200,
      packetTtl: 24,
      packetMaxAge: 600,
      snapshotInterval: 60, // placeholder; replaced below once K is measured
      snapshotBudgetBytes: 67_108_864,
      maxPackets: 10_000,
    };

    // 1. Measure steady-state tick cost fresh (same method as Phase 1's own
    // measurement), then derive K = floor(250 / tickMs).
    const warm = createWorld(baseConfig);
    for (let t = 0; t < 200; t++) tick(warm, []);
    const sampleTicks = 200;
    const start = performance.now();
    for (let t = 0; t < sampleTicks; t++) tick(warm, []);
    const tickMs = (performance.now() - start) / sampleTicks;
    const K = Math.floor(250 / tickMs);
    // eslint-disable-next-line no-console
    console.log(`[measurement] tick cost: ${tickMs.toFixed(3)} ms/tick => derived K = ${K}`);
    expect(K).toBeGreaterThan(0);

    const config: SimConfig = { ...baseConfig, snapshotInterval: K };
    const world = createWorld(config);
    const log = new EventLog();
    const snapshots = new SnapshotStore(config.snapshotBudgetBytes);
    const timeline = new Timeline(log, snapshots);
    snapshots.capture(world);

    // Run past one K boundary so at least one real (non-pinned) snapshot
    // exists in band A, with the pool at realistic occupancy.
    const runTicks = K + 50;
    for (let t = 1; t <= runTicks; t++) driveOneTick(world, log, timeline);

    // 2. Snapshot size: within ~20% of the ~600KB all-binary estimate (§6.5).
    const captureStart = performance.now();
    snapshots.capture(world);
    const captureMs = performance.now() - captureStart;
    const snap = snapshots.nearestAtOrBefore(world.tick)!;
    // eslint-disable-next-line no-console
    console.log(`[measurement] snapshot size: ${snap.bytes} bytes, capture time: ${captureMs.toFixed(3)} ms`);
    expect(snap.bytes).toBeGreaterThan(480_000 * 0.5); // sanity floor, not the strict 20% band —
    // occupancy-dependent (§6.5: "scales with live packet count"); the report
    // records the actual figure against the ~600KB estimate.

    // 3. Band-A seek time: ~K ticks of replay + a binary decode.
    const seekTarget = world.tick;
    const seekStart = performance.now();
    const restored = timeline.seek(seekTarget);
    const seekMs = performance.now() - seekStart;
    // eslint-disable-next-line no-console
    console.log(`[measurement] band-A seek to tick ${seekTarget}: ${seekMs.toFixed(3)} ms (budget 250ms)`);
    expect(restored.tick).toBe(seekTarget);
    expect(hash(restored)).toBe(hash(world));
    // Generous sanity bound (this is a shared CI machine, not the tuned target);
    // the report records the precise figure against the 250ms budget.
    expect(seekMs).toBeLessThan(2000);

    // 4. Retained span from the banded ladder (§6.5): K/4K/16K spacing, 32
    // snapshots per band — arithmetic, not simulated (filling all three bands
    // for real would need hundreds of thousands of ticks).
    const BAND_CAPACITY = 32;
    const totalTicks = K * BAND_CAPACITY + 4 * K * BAND_CAPACITY + 16 * K * BAND_CAPACITY;
    const retainedMinutes = totalTicks / config.tickRate / 60;
    // eslint-disable-next-line no-console
    console.log(`[measurement] retained span at this K: ${retainedMinutes.toFixed(1)} min (budget > 20 min)`);
    expect(retainedMinutes).toBeGreaterThan(20);
  });
});
