import { PacketStatus } from './types';
import type { World } from './types';

// Deterministic FNV-1a hash of world state — the test oracle for replay and
// determinism (§5.1). Coverage is normative:
//   INCLUDES: tick, rngState, every node's status / ring-queue CONTENTS (not
//   raw backing-array bytes) / counters, every link's status / directional
//   counters / utilization, all NON-POOLED packet columns, activeBursts, stats.
//   EXCLUDES: routing, adjacency (derived), config (immutable), pooled slot
//   contents (stale garbage), freeList order (only its length would matter,
//   and length isn't part of World — it's reconstructible from status).

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const scratch = new DataView(new ArrayBuffer(8));

function mixByte(h: number, byte: number): number {
  h = (h ^ (byte & 0xff)) >>> 0;
  return Math.imul(h, FNV_PRIME) >>> 0;
}

function mixInt32(h: number, v: number): number {
  scratch.setInt32(0, v | 0, true);
  for (let i = 0; i < 4; i++) h = mixByte(h, scratch.getUint8(i));
  return h;
}

function mixFloat64(h: number, v: number): number {
  scratch.setFloat64(0, v, true);
  for (let i = 0; i < 8; i++) h = mixByte(h, scratch.getUint8(i));
  return h;
}

function mixString(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) h = mixByte(h, s.charCodeAt(i));
  return h;
}

function hashMeta(world: World): number {
  let h = FNV_OFFSET;
  h = mixInt32(h, world.tick);
  h = mixInt32(h, world.rngState);
  for (const b of world.activeBursts) {
    h = mixInt32(h, b.untilTick);
    h = mixInt32(h, b.srcRegion);
    h = mixFloat64(h, b.multiplier);
  }
  return h;
}

function hashNodes(world: World): number {
  let h = FNV_OFFSET;
  for (const node of world.nodes) {
    h = mixString(h, node.status);
    h = mixInt32(h, node.queueCount);
    h = mixInt32(h, node.processedThisTick);
    // Logical FIFO contents, walked from queueHead — not raw backing bytes —
    // so a live world and a restored-then-replayed twin (which resets
    // queueHead to 0 on restore, §6.2) still hash equal.
    for (let i = 0; i < node.queueCount; i++) {
      h = mixInt32(h, node.queue[(node.queueHead + i) % node.queueCapacity]);
    }
  }
  return h;
}

function hashLinks(world: World): number {
  let h = FNV_OFFSET;
  for (const link of world.links) {
    h = mixString(h, link.status);
    h = mixInt32(h, link.admittedAB);
    h = mixInt32(h, link.admittedBA);
    h = mixFloat64(h, link.utilAB);
    h = mixFloat64(h, link.utilBA);
    h = mixInt32(h, link.overloadTicks);
  }
  return h;
}

function hashPackets(world: World): number {
  let h = FNV_OFFSET;
  // freeList ORDER is excluded (restore always rebuilds it ascending — order
  // carries no meaning), but its LENGTH does contribute: it's how many pool
  // slots are currently free, a real fact about world state that a pure
  // alloc/free bug could otherwise desync between two runs without any
  // other component's hash ever catching it.
  h = mixInt32(h, world.freeCount);
  const p = world.packets;
  for (let id = 0; id < p.highWater; id++) {
    if (p.status[id] === PacketStatus.Pooled) continue; // stale garbage, excluded
    h = mixInt32(h, p.src[id]);
    h = mixInt32(h, p.dst[id]);
    h = mixInt32(h, p.status[id]);
    h = mixInt32(h, p.currentLink[id]);
    h = mixInt32(h, p.progressTicks[id]);
    h = mixInt32(h, p.fromNode[id]);
    h = mixInt32(h, p.hops[id]);
    h = mixInt32(h, p.ttl[id]);
    h = mixInt32(h, p.bornAt[id]);
    h = mixInt32(h, p.diedAt[id]);
    h = mixInt32(h, p.dropReason[id]);
  }
  return h;
}

function hashStats(world: World): number {
  let h = FNV_OFFSET;
  const s = world.stats;
  h = mixInt32(h, s.spawned);
  h = mixInt32(h, s.delivered);
  h = mixInt32(h, s.dropped);
  h = mixInt32(h, s.inFlight);
  h = mixInt32(h, s.queued);
  h = mixFloat64(h, s.avgLatencyTicks);
  return h;
}

// Same coverage, reported per component so a divergence names which part of
// 10,000 packets of state disagreed instead of just that something did.
export function hashParts(world: World): { meta: number; nodes: number; links: number; packets: number; stats: number } {
  return {
    meta: hashMeta(world),
    nodes: hashNodes(world),
    links: hashLinks(world),
    packets: hashPackets(world),
    stats: hashStats(world),
  };
}

// Small stable 3-int mix, reused by chaos/incidents.ts to derive Incident.id
// from (startTick, kindOrdinal, primarySubjectId) — never a counter (§4.8),
// so ids survive detector.reset() + replay unchanged. Lives here rather than
// duplicated in chaos/ since chaos/ may import sim/ (§2.3).
export function hashTriple(a: number, b: number, c: number): number {
  let h = FNV_OFFSET;
  h = mixInt32(h, a);
  h = mixInt32(h, b);
  h = mixInt32(h, c);
  return h;
}

export function hash(world: World): number {
  const parts = hashParts(world);
  let h = FNV_OFFSET;
  h = mixInt32(h, parts.meta);
  h = mixInt32(h, parts.nodes);
  h = mixInt32(h, parts.links);
  h = mixInt32(h, parts.packets);
  h = mixInt32(h, parts.stats);
  return h;
}
