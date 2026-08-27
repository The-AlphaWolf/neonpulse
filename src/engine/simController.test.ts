// T11 — §6.4 branching semantics, asserted on the SHIPPING path.
//
// timeline.test.ts's T2b proves the branch is deterministic once the future
// has been truncated, but it performs that truncation itself. Nothing had
// ever asserted that the app reaches it: SimController never called
// log.truncateAfter / snapshots.truncateAfter, so a rewind-then-inject in the
// real UI left the abandoned timeline's events scheduled and — worse — its
// snapshots winning nearestAtOrBefore(), so a later seek restored a world the
// current timeline never produced. Regression coverage for that fix.
import { describe, expect, it } from 'vitest';
import { hash } from '../sim/hash';
import type { SimConfig, SimEvent, World } from '../sim/types';
import { SimController } from './simController';

const config: SimConfig = {
  seed: 12345,
  tickRate: 30,
  nodeCount: 60,
  topology: 'scale-free',
  trafficRate: 8,
  packetTtl: 32,
  packetMaxAge: 600,
  snapshotInterval: 25,
  snapshotBudgetBytes: 64 * 1024 * 1024,
  maxPackets: 2000,
};

// SimController advances off a wall-clock accumulator; feed it monotonic
// frame stamps one tick apart so a run is exact and reproducible.
function runTo(c: SimController, targetTick: number): void {
  let frame = 0;
  while (c.getTick() < targetTick) {
    c.frame(frame * (1000 / config.tickRate) + 1);
    frame++;
    if (frame > 100_000) throw new Error('runTo: did not reach target');
  }
}

const worldOf = (c: SimController): World => (c as unknown as { world: World }).world;
const logOf = (c: SimController): { eventsAt(t: number): readonly SimEvent[] } =>
  (c as unknown as { log: { eventsAt(t: number): readonly SimEvent[] } }).log;

describe('T11 SimController branching (§6.4)', () => {
  it('rewind + inject discards the abandoned future events', () => {
    const c = new SimController(config);
    c.start();
    runTo(c, 300);

    // Schedule work well past the rewind point: regionOutage emits a fail
    // batch now plus a recover batch 100 ticks later.
    c.regionOutageAt(11, 1);
    const branchPoint = c.getTick() - 200;

    c.seek(branchPoint);
    c.failNode(21); // the branching input

    const log = logOf(c);
    let afterBranch = 0;
    for (let t = branchPoint + 1; t <= branchPoint + 400; t++) afterBranch += log.eventsAt(t).length;

    // Exactly the one event just injected — everything the abandoned
    // timeline had scheduled after the branch point is gone.
    expect(afterBranch).toBe(1);
    expect(log.eventsAt(branchPoint + 1)).toHaveLength(1);
    expect(log.eventsAt(branchPoint + 1)[0]).toMatchObject({ type: 'node:fail', nodeId: 21 });
  });

  it('after branching, seeking a just-simulated tick reproduces the branch', () => {
    const c = new SimController(config);
    c.start();
    runTo(c, 300); // original timeline captures snapshots at every K=25

    c.seek(100);
    c.failNode(3); // branch
    runTo(c, 200); // branch runs forward over ticks the old timeline also covered

    const live = hash(worldOf(c));
    c.seek(200);
    // Without truncation this restored the ABANDONED timeline's tick-200
    // snapshot, which nearestAtOrBefore() still preferred on the tie.
    expect(hash(worldOf(c))).toBe(live);
  });

  it('the branched timeline is itself deterministic end to end', () => {
    const build = (): SimController => {
      const c = new SimController(config);
      c.start();
      runTo(c, 300);
      c.seek(100);
      c.failNode(3);
      runTo(c, 250);
      return c;
    };
    expect(hash(worldOf(build()))).toBe(hash(worldOf(build())));
  });

  it('seeking alone does not truncate — scrubbing back and forward is read-only', () => {
    const c = new SimController(config);
    c.start();
    runTo(c, 300);
    const present = hash(worldOf(c));

    c.seek(100);
    expect(c.getTick()).toBe(100);
    c.seek(300); // no input in between: the future must still be reachable
    expect(c.getTick()).toBe(300);
    expect(hash(worldOf(c))).toBe(present);
  });

  it('a multi-tick batch is not truncated by its own later events', () => {
    const c = new SimController(config);
    c.start();
    runTo(c, 300);

    c.seek(100);
    c.regionOutageAt(11, 1); // fails at 101, recovers at 201 — one append call
    const log = logOf(c);
    expect(log.eventsAt(101).length).toBeGreaterThan(0);
    expect(log.eventsAt(201).length).toBe(log.eventsAt(101).length);

    // A second, independent input after the branch must not wipe the first.
    c.failNode(42);
    expect(log.eventsAt(201).length).toBeGreaterThan(0);
  });
});
