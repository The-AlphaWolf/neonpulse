// T8 (§10, §12.3): scripted event sequence -> expected incident open/close
// ticks; correlated failures within window -> single cascade; after
// reset() + seek-with-observer, the rebuilt list matches the live run's
// list, id values included.
//
// The replay-parity test below deliberately does NOT import timeMachine/ —
// chaos/ may import sim/ only (§2.3), lint-enforced file-glob-wide including
// tests. Timeline.seek(t, observer) is, mechanically, exactly "deserialize
// the nearest retained snapshot, then tick() forward to t calling observer
// each time" (§6.3); replaying the identical event schedule from a fresh
// createWorld(config) of the same seed to the same tick, calling
// detector.onTick each tick, is that same operation with the nearest
// snapshot being the pinned tick-0 one — exercising the exact property T8
// cares about (reset() + re-walking the tick sequence reproduces an
// identical incident list, ids included) without the boundary violation.
// The specific integration of detector.reset()/onTick as Timeline's actual
// ReplayObserver argument is engine/'s wiring (§7.4) — SimController, Phase 4.
import { describe, expect, it } from 'vitest';
import { createWorld, tick } from '../sim/world';
import type { SimConfig, SimEvent } from '../sim/types';
import { IncidentDetector } from './incidents';

function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    seed: 5,
    tickRate: 30,
    nodeCount: 10,
    topology: 'grid',
    trafficRate: 2,
    packetTtl: 20,
    packetMaxAge: 600,
    snapshotInterval: 10,
    snapshotBudgetBytes: 67_108_864,
    maxPackets: 300,
    ...overrides,
  };
}

describe('T8 incident detector — scripted open/close', () => {
  it('opens a node-outage at the fail tick and closes it at the recover tick', () => {
    const world = createWorld(makeConfig());
    const detector = new IncidentDetector();
    detector.onTick(world); // tick 0, nothing scheduled

    const events = (t: number): SimEvent[] => {
      if (t === 20) return [{ tick: t, type: 'node:fail', nodeId: 3 }];
      if (t === 45) return [{ tick: t, type: 'node:recover', nodeId: 3 }];
      return [];
    };
    for (let t = 1; t <= 60; t++) {
      tick(world, events(t));
      detector.onTick(world);
    }

    expect(detector.incidents).toHaveLength(1);
    const inc = detector.incidents[0];
    expect(inc.kind).toBe('node-outage');
    expect(inc.startTick).toBe(20);
    expect(inc.endTick).toBe(45);
    expect(inc.subjects.nodes).toEqual([3]);
  });

  it('opens a link-outage at link:down and closes it at link:up', () => {
    const world = createWorld(makeConfig());
    const detector = new IncidentDetector();
    detector.onTick(world);

    const events = (t: number): SimEvent[] => {
      if (t === 10) return [{ tick: t, type: 'link:down', linkId: 0 }];
      if (t === 30) return [{ tick: t, type: 'link:up', linkId: 0 }];
      return [];
    };
    for (let t = 1; t <= 40; t++) {
      tick(world, events(t));
      detector.onTick(world);
    }

    expect(detector.incidents).toHaveLength(1);
    expect(detector.incidents[0]).toMatchObject({ kind: 'link-outage', startTick: 10, endTick: 30, subjects: { nodes: [], links: [0] } });
  });
});

describe('T8 incident detector — correlated failures merge into one cascade', () => {
  it('merges two node failures 10 ticks apart into a single cascade incident', () => {
    const world = createWorld(makeConfig());
    const detector = new IncidentDetector();
    detector.onTick(world);

    const events = (t: number): SimEvent[] => {
      if (t === 50) return [{ tick: t, type: 'node:fail', nodeId: 2 }];
      if (t === 60) return [{ tick: t, type: 'node:fail', nodeId: 6 }];
      if (t === 200) return [{ tick: t, type: 'node:recover', nodeId: 2 }];
      if (t === 210) return [{ tick: t, type: 'node:recover', nodeId: 6 }];
      return [];
    };
    for (let t = 1; t <= 250; t++) {
      tick(world, events(t));
      detector.onTick(world);
    }

    const cascades = detector.incidents.filter((i) => i.kind === 'cascade');
    expect(cascades).toHaveLength(1);
    expect(cascades[0].startTick).toBe(50);
    expect(cascades[0].endTick).toBe(210);
    expect(cascades[0].subjects.nodes.sort((a, b) => a - b)).toEqual([2, 6]);
    expect(detector.incidents.some((i) => i.kind === 'node-outage')).toBe(false);
  });

  it('does NOT merge two node failures far apart (outside the correlation window)', () => {
    const world = createWorld(makeConfig());
    const detector = new IncidentDetector();
    detector.onTick(world);

    const events = (t: number): SimEvent[] => {
      if (t === 50) return [{ tick: t, type: 'node:fail', nodeId: 2 }];
      if (t === 60) return [{ tick: t, type: 'node:recover', nodeId: 2 }];
      if (t === 1000) return [{ tick: t, type: 'node:fail', nodeId: 6 }];
      if (t === 1010) return [{ tick: t, type: 'node:recover', nodeId: 6 }];
      return [];
    };
    for (let t = 1; t <= 1050; t++) {
      tick(world, events(t));
      detector.onTick(world);
    }

    expect(detector.incidents.filter((i) => i.kind === 'cascade')).toHaveLength(0);
    expect(detector.incidents.filter((i) => i.kind === 'node-outage')).toHaveLength(2);
  });
});

describe('T8 replay parity', () => {
  it('rebuilds an identical incident list (id values included) after reset() + re-walking the same tick sequence', () => {
    const config = makeConfig();
    const schedule = (t: number): SimEvent[] => {
      if (t === 30) return [{ tick: t, type: 'node:fail', nodeId: 1 }];
      if (t === 35) return [{ tick: t, type: 'link:down', linkId: 0 }]; // correlated with the node fail above
      if (t === 90) return [{ tick: t, type: 'node:recover', nodeId: 1 }];
      if (t === 95) return [{ tick: t, type: 'link:up', linkId: 0 }];
      if (t === 500) return [{ tick: t, type: 'node:fail', nodeId: 4 }]; // isolated, far outside the window
      if (t === 520) return [{ tick: t, type: 'node:recover', nodeId: 4 }];
      return [];
    };
    const TOTAL_TICKS = 600;

    const liveWorld = createWorld(config);
    const detector = new IncidentDetector();
    detector.onTick(liveWorld);
    for (let t = 1; t <= TOTAL_TICKS; t++) {
      tick(liveWorld, schedule(t));
      detector.onTick(liveWorld);
    }
    const liveIncidents = JSON.parse(JSON.stringify(detector.incidents));
    expect(liveIncidents.length).toBeGreaterThan(0);

    // "Seek-with-observer" (§7.2/§7.4): reset(), then re-walk the identical
    // tick sequence from scratch — mechanically what Timeline.seek(t, observer)
    // does when the nearest retained snapshot is the pinned tick-0 one.
    detector.reset();
    const replayedWorld = createWorld(config);
    detector.onTick(replayedWorld);
    for (let t = 1; t <= TOTAL_TICKS; t++) {
      tick(replayedWorld, schedule(t));
      detector.onTick(replayedWorld);
    }

    expect(replayedWorld.tick).toBe(TOTAL_TICKS);
    expect(detector.incidents).toEqual(liveIncidents);
    // ids specifically, since a counter-based id would pass a structural
    // equality check too if both runs happened to produce entries in the
    // same order — this asserts the actual numeric id values match.
    expect(detector.incidents.map((i) => i.id)).toEqual(liveIncidents.map((i: { id: number }) => i.id));
  });
});
