// §7.1/§7.2: seeded scripts that pre-generate event schedules. Each scenario
// MUST use its OWN PRNG instance, never the world's (world.rngState is never
// touched here — deliberately not sim/rng.ts's rngNext, which takes a World
// and would either perturb rngState or require a fake World; a local
// mulberry32 closure keeps generation fully independent of sim randomness).
// Scenarios only see (config, seed) — never a World — so they stick to
// node-scoped events (node:fail/recover, traffic:burst by nodeId); link
// topology doesn't exist yet at generation time. regionOutage (chaosEvents.ts)
// is the one constructor that needs a live World and is used directly by
// callers, not wrapped into a named scenario here.
import type { NodeId, SimConfig, SimEvent, Tick } from '../sim/types';

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    const a = (state + 0x6d2b79f5) | 0;
    state = a;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Scenario = {
  name: 'random-chaos' | 'cascade-primer' | 'rush-hour';
  generate(config: SimConfig, seed: number): SimEvent[];
};

// ── random-chaos ────────────────────────────────────────────────────────
const RANDOM_HORIZON: Tick = 3000;
const RANDOM_FAIL_FRACTION = 0.05; // fraction of nodeCount that gets a fail/recover pair
const RANDOM_MIN_RECOVER_DELAY: Tick = 20;
const RANDOM_MAX_RECOVER_DELAY: Tick = 300;
const RANDOM_BURST_COUNT = 6;
const RANDOM_BURST_MULTIPLIER = 4;
const RANDOM_BURST_DURATION: Tick = 150;

function randomChaos(config: SimConfig, seed: number): SimEvent[] {
  const rng = makeRng(seed);
  const events: SimEvent[] = [];
  const failCount = Math.max(1, Math.floor(config.nodeCount * RANDOM_FAIL_FRACTION));

  for (let i = 0; i < failCount; i++) {
    const nodeId: NodeId = Math.floor(rng() * config.nodeCount);
    const failTick = 1 + Math.floor(rng() * (RANDOM_HORIZON - RANDOM_MAX_RECOVER_DELAY - 1));
    const recoverDelay = RANDOM_MIN_RECOVER_DELAY + Math.floor(rng() * (RANDOM_MAX_RECOVER_DELAY - RANDOM_MIN_RECOVER_DELAY));
    events.push({ tick: failTick, type: 'node:fail', nodeId });
    events.push({ tick: failTick + recoverDelay, type: 'node:recover', nodeId });
  }

  for (let i = 0; i < RANDOM_BURST_COUNT; i++) {
    const srcRegion: NodeId = Math.floor(rng() * config.nodeCount);
    const burstTick = 1 + Math.floor(rng() * (RANDOM_HORIZON - 1));
    events.push({ tick: burstTick, type: 'traffic:burst', srcRegion, multiplier: RANDOM_BURST_MULTIPLIER, duration: RANDOM_BURST_DURATION });
  }

  return events;
}

// ── cascade-primer ──────────────────────────────────────────────────────
// Deterministically loads the network hard enough, on any topology, to push
// at least one link's utilization over the sim's own cascade threshold
// (§7.3) for long enough that it self-degrades and — with the resulting
// reroute concentrating load further — a second link follows: a hash-
// verifiable, reliably-reproduced cascade. Reliability comes from magnitude
// (most of the network bursts at once, plus a handful of early failures thin
// out alternate paths), not from luck — the seed only jitters which nodes.
const CASCADE_FAIL_FRACTION = 0.04;
const CASCADE_BURST_FRACTION = 0.6; // most of the network bursts, so surviving links carry it all
const CASCADE_BURST_MULTIPLIER = 12;
const CASCADE_BURST_DURATION: Tick = 500;

function cascadePrimer(config: SimConfig, seed: number): SimEvent[] {
  const rng = makeRng(seed);
  const events: SimEvent[] = [];
  const failCount = Math.max(1, Math.floor(config.nodeCount * CASCADE_FAIL_FRACTION));
  const burstCount = Math.max(1, Math.floor(config.nodeCount * CASCADE_BURST_FRACTION));

  const failed = new Set<NodeId>();
  for (let i = 0; i < failCount; i++) {
    const nodeId: NodeId = Math.floor(rng() * config.nodeCount);
    if (failed.has(nodeId)) continue;
    failed.add(nodeId);
    events.push({ tick: 1, type: 'node:fail', nodeId });
  }

  const burst = new Set<NodeId>();
  for (let i = 0; i < burstCount; i++) {
    const srcRegion: NodeId = Math.floor(rng() * config.nodeCount);
    if (failed.has(srcRegion) || burst.has(srcRegion)) continue;
    burst.add(srcRegion);
    events.push({ tick: 2, type: 'traffic:burst', srcRegion, multiplier: CASCADE_BURST_MULTIPLIER, duration: CASCADE_BURST_DURATION });
  }

  return events;
}

// ── rush-hour ────────────────────────────────────────────────────────────
// Periodic broad traffic waves (no failures) — a daily-commute pattern
// rather than a failure scenario.
const RUSH_WAVE_COUNT = 4;
const RUSH_WAVE_INTERVAL: Tick = 500;
const RUSH_WAVE_SPAN: Tick = 200; // duration of each wave's burst
const RUSH_PARTICIPATION_STRIDE = 3; // roughly every 3rd node joins a wave
const RUSH_MULTIPLIER = 3;

function rushHour(config: SimConfig, seed: number): SimEvent[] {
  const rng = makeRng(seed);
  const events: SimEvent[] = [];
  for (let wave = 0; wave < RUSH_WAVE_COUNT; wave++) {
    const waveTick = 1 + wave * RUSH_WAVE_INTERVAL;
    const offset = Math.floor(rng() * RUSH_PARTICIPATION_STRIDE);
    for (let nodeId = offset; nodeId < config.nodeCount; nodeId += RUSH_PARTICIPATION_STRIDE) {
      events.push({ tick: waveTick, type: 'traffic:burst', srcRegion: nodeId, multiplier: RUSH_MULTIPLIER, duration: RUSH_WAVE_SPAN });
    }
  }
  return events;
}

export const scenarios: Scenario[] = [
  { name: 'random-chaos', generate: randomChaos },
  { name: 'cascade-primer', generate: cascadePrimer },
  { name: 'rush-hour', generate: rushHour },
];
