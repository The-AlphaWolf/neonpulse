// §6.2: World ⇄ Snapshot bytes. Binary columns throughout (nodes, links,
// packets) — the §6.5 retention ladder is sized on all-binary snapshots and
// does not hold at JSON sizes. Excludes `routing`, `adjacency`, `config`
// (derived/immutable — §4.9, §6.2); `deserialize` rebuilds/reattaches them.
//
// Byte stream starts with a version + packet-field-count header so a codec
// drift (a Packet field added without updating this file) is rejected rather
// than silently decoded into misaligned columns.
import { createPacketPool } from './packets';
import type { LinkId, LinkStatus, NodeStatus, SimConfig, SimLink, SimNode, World, WorldStats } from './types';

const FORMAT_VERSION = 2; // bumped: Phase 3 adds SimLink.overloadTicks to the link columns
// src, dst, status, currentLink, progressTicks, fromNode, hops, ttl, bornAt,
// diedAt, dropReason — every PacketPool column. Bump alongside PACKET_FIELD_COUNT
// whenever a column is added or removed.
const PACKET_FIELD_COUNT = 11;

const NODE_STATUS_ORDINAL: Record<NodeStatus, number> = { up: 0, down: 1, degraded: 2 };
const NODE_STATUS_BY_ORDINAL: NodeStatus[] = ['up', 'down', 'degraded'];
const LINK_STATUS_ORDINAL: Record<LinkStatus, number> = { up: 0, down: 1, degraded: 2 };
const LINK_STATUS_BY_ORDINAL: LinkStatus[] = ['up', 'down', 'degraded'];
const NODE_KIND_ORDINAL: Record<SimNode['kind'], number> = { core: 0, edge: 1, leaf: 2 };
const NODE_KIND_BY_ORDINAL: SimNode['kind'][] = ['core', 'edge', 'leaf'];

// Growable byte writer. Snapshot size isn't known up front (queue occupancy
// and live-packet count vary), so this doubles rather than requiring a
// two-pass size computation. Scalar fields go through DataView at an
// explicit little-endian byte order; `raw()` bulk-copies an existing typed
// array's bytes directly (native byte order — see raw()'s own note) for the
// pool columns, where per-field DataView calls measured ~7ms at target scale
// against the §6.5/§12.2 "sub-millisecond capture" requirement.
class ByteWriter {
  private buf: ArrayBuffer;
  private view: DataView;
  private u8view: Uint8Array;
  private offset = 0;

  constructor(initialCapacity: number) {
    this.buf = new ArrayBuffer(initialCapacity);
    this.view = new DataView(this.buf);
    this.u8view = new Uint8Array(this.buf);
  }

  private ensure(extra: number): void {
    if (this.offset + extra <= this.buf.byteLength) return;
    let cap = this.buf.byteLength * 2;
    while (cap < this.offset + extra) cap *= 2;
    const next = new ArrayBuffer(cap);
    new Uint8Array(next).set(this.u8view.subarray(0, this.offset));
    this.buf = next;
    this.view = new DataView(next);
    this.u8view = new Uint8Array(next);
  }

  u8(v: number): void {
    this.ensure(1);
    this.view.setUint8(this.offset, v);
    this.offset += 1;
  }
  u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.offset, v, true);
    this.offset += 4;
  }
  i32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.offset, v, true);
    this.offset += 4;
  }
  f64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.offset, v, true);
    this.offset += 8;
  }
  // Bulk-copies `view`'s bytes verbatim (memcpy speed, no per-element loop).
  // For typed-array columns this carries the PLATFORM's native byte order —
  // every realistic deployment target (V8/JSC/SpiderMonkey on x86/ARM) is
  // little-endian, matching the explicit `true` used everywhere else here, so
  // this is safe in practice without tracking a separate byte order per section.
  raw(view: Uint8Array): void {
    this.ensure(view.length);
    this.u8view.set(view, this.offset);
    this.offset += view.length;
  }
  finish(): Uint8Array {
    return new Uint8Array(this.buf, 0, this.offset);
  }
}

class ByteReader {
  private readonly view: DataView;
  private readonly u8view: Uint8Array;
  private offset = 0;
  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.u8view = bytes;
  }
  u8(): number {
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }
  u32(): number {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }
  i32(): number {
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }
  f64(): number {
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }
  // Reads `length` raw bytes and copies them into `dest` at `destOffset` — the
  // read-side counterpart of ByteWriter.raw().
  rawInto(dest: Uint8Array, destOffset: number, length: number): void {
    dest.set(this.u8view.subarray(this.offset, this.offset + length), destOffset);
    this.offset += length;
  }
}

// Bulk-copy helper: the byte view over an Int32Array/Uint8Array column,
// truncated to `count` elements — used for both write (source) and as the
// destination for a read-side rawInto().
function i32Bytes(column: Int32Array, count: number): Uint8Array {
  return new Uint8Array(column.buffer, column.byteOffset, count * 4);
}

export function serialize(world: World): Uint8Array {
  const w = new ByteWriter(1 << 16);
  w.u32(FORMAT_VERSION);
  w.u32(PACKET_FIELD_COUNT);

  w.i32(world.tick);
  w.i32(world.rngState);

  w.u32(world.activeBursts.length);
  for (const b of world.activeBursts) {
    w.i32(b.untilTick);
    w.i32(b.srcRegion);
    w.f64(b.multiplier);
  }

  const s = world.stats;
  w.i32(s.spawned);
  w.i32(s.delivered);
  w.i32(s.dropped);
  w.i32(s.inFlight);
  w.i32(s.queued);
  w.f64(s.avgLatencyTicks);

  // Nodes: full binary columns, topology + mutable fields alike (§6.5's
  // sizing table prices this in — no delta/dedup scheme). Ring queue emitted
  // head-first in logical order, queueCount entries (§6.2), not raw backing
  // bytes. 500 nodes is cheap enough per-field (not the measured hot path).
  w.u32(world.nodes.length);
  for (const node of world.nodes) {
    w.i32(node.x);
    w.i32(node.y);
    w.i32(node.z);
    w.u8(NODE_STATUS_ORDINAL[node.status]);
    w.u8(NODE_KIND_ORDINAL[node.kind]);
    w.i32(node.queueCapacity);
    w.i32(node.queueCount);
    w.i32(node.processedThisTick);
    for (let i = 0; i < node.queueCount; i++) {
      w.i32(node.queue[(node.queueHead + i) % node.queueCapacity]);
    }
  }

  w.u32(world.links.length);
  for (const link of world.links) {
    w.i32(link.a);
    w.i32(link.b);
    w.u8(LINK_STATUS_ORDINAL[link.status]);
    w.i32(link.baseLatency);
    w.i32(link.capacity);
    w.i32(link.admittedAB);
    w.i32(link.admittedBA);
    w.f64(link.utilAB);
    w.f64(link.utilBA);
    w.i32(link.overloadTicks);
  }

  // Packets: pool columns truncated at highWater, copied as whole columns
  // (bulk memcpy) rather than field-by-field per packet — the hot path at
  // target scale (thousands of active slots). Pooled slots' bytes ride along
  // as "stale garbage" (hash.ts already excludes them from comparison, §5.1)
  // rather than being branched around; that branch was previously the reason
  // this couldn't be a straight column copy.
  const p = world.packets;
  const hw = p.highWater;
  w.u32(p.capacity);
  w.u32(hw);
  w.u32(world.freeCount);
  // freeList's meaningful prefix, in plain ascending INDEX order (i.e. a
  // verbatim copy of positions 0..freeCount-1). Its VALUE order is a live
  // run's history-dependent LIFO stack, not something re-derivable from
  // membership — it determines which id the *next* allocPacket() hands out,
  // so it must round-trip exactly, even though hash() excludes it (only
  // length matters for state equality at the moment of capture — §5.1).
  w.raw(i32Bytes(world.freeList, world.freeCount));
  w.raw(p.status.subarray(0, hw));
  w.raw(i32Bytes(p.src, hw));
  w.raw(i32Bytes(p.dst, hw));
  w.raw(i32Bytes(p.currentLink, hw));
  w.raw(i32Bytes(p.progressTicks, hw));
  w.raw(i32Bytes(p.fromNode, hw));
  w.raw(i32Bytes(p.hops, hw));
  w.raw(i32Bytes(p.ttl, hw));
  w.raw(i32Bytes(p.bornAt, hw));
  w.raw(i32Bytes(p.diedAt, hw));
  w.raw(p.dropReason.subarray(0, hw));

  return w.finish();
}

export function deserialize(bytes: Uint8Array, config: SimConfig): World {
  const r = new ByteReader(bytes);
  const version = r.u32();
  const fieldCount = r.u32();
  if (version !== FORMAT_VERSION) {
    throw new Error(`deserialize: unsupported snapshot format version ${version} (expected ${FORMAT_VERSION})`);
  }
  if (fieldCount !== PACKET_FIELD_COUNT) {
    throw new Error(`deserialize: packet field count ${fieldCount} does not match codec's ${PACKET_FIELD_COUNT} — refusing to decode misaligned columns`);
  }

  const tick = r.i32();
  const rngState = r.i32();

  const burstCount = r.u32();
  const activeBursts: World['activeBursts'] = [];
  for (let i = 0; i < burstCount; i++) {
    activeBursts.push({ untilTick: r.i32(), srcRegion: r.i32(), multiplier: r.f64() });
  }

  const stats: WorldStats = {
    spawned: r.i32(),
    delivered: r.i32(),
    dropped: r.i32(),
    inFlight: r.i32(),
    queued: r.i32(),
    avgLatencyTicks: r.f64(),
  };

  const nodeCount = r.u32();
  if (nodeCount !== config.nodeCount) {
    throw new Error(`deserialize: snapshot node count ${nodeCount} does not match config.nodeCount ${config.nodeCount}`);
  }
  const nodes: SimNode[] = new Array(nodeCount);
  for (let id = 0; id < nodeCount; id++) {
    const x = r.i32();
    const y = r.i32();
    const z = r.i32();
    const status = NODE_STATUS_BY_ORDINAL[r.u8()];
    const kind = NODE_KIND_BY_ORDINAL[r.u8()];
    const queueCapacity = r.i32();
    const queueCount = r.i32();
    const processedThisTick = r.i32();
    const queue = new Int32Array(queueCapacity);
    for (let i = 0; i < queueCount; i++) queue[i] = r.i32();
    // queueHead resets to 0 on restore (§6.2) — the ring was just re-emitted
    // in logical order, so index 0 IS the logical head now.
    nodes[id] = { id, x, y, z, status, kind, queue, queueHead: 0, queueCount, queueCapacity, processedThisTick };
  }

  const linkCount = r.u32();
  const links: SimLink[] = new Array(linkCount);
  for (let id = 0; id < linkCount; id++) {
    const a = r.i32();
    const b = r.i32();
    const status = LINK_STATUS_BY_ORDINAL[r.u8()];
    const baseLatency = r.i32();
    const capacity = r.i32();
    const admittedAB = r.i32();
    const admittedBA = r.i32();
    const utilAB = r.f64();
    const utilBA = r.f64();
    const overloadTicks = r.i32();
    links[id] = { id, a, b, status, baseLatency, capacity, admittedAB, admittedBA, utilAB, utilBA, overloadTicks };
  }

  const poolCapacity = r.u32();
  if (poolCapacity !== config.maxPackets) {
    throw new Error(`deserialize: snapshot pool capacity ${poolCapacity} does not match config.maxPackets ${config.maxPackets}`);
  }
  const highWater = r.u32();
  const freeCount = r.u32();

  // freeList: bulk-read the same verbatim prefix that was written (see the
  // write-side comment in serialize()) — never re-derived from membership.
  const freeList = new Int32Array(poolCapacity);
  r.rawInto(i32Bytes(freeList, freeCount), 0, freeCount * 4);

  const packets = createPacketPool(poolCapacity);
  packets.highWater = highWater;
  r.rawInto(packets.status, 0, highWater);
  r.rawInto(i32Bytes(packets.src, highWater), 0, highWater * 4);
  r.rawInto(i32Bytes(packets.dst, highWater), 0, highWater * 4);
  r.rawInto(i32Bytes(packets.currentLink, highWater), 0, highWater * 4);
  r.rawInto(i32Bytes(packets.progressTicks, highWater), 0, highWater * 4);
  r.rawInto(i32Bytes(packets.fromNode, highWater), 0, highWater * 4);
  r.rawInto(i32Bytes(packets.hops, highWater), 0, highWater * 4);
  r.rawInto(i32Bytes(packets.ttl, highWater), 0, highWater * 4);
  r.rawInto(i32Bytes(packets.bornAt, highWater), 0, highWater * 4);
  r.rawInto(i32Bytes(packets.diedAt, highWater), 0, highWater * 4);
  r.rawInto(packets.dropReason, 0, highWater);
  // Pooled slots' other columns ride along as whatever was captured (stale
  // garbage from a previous life, or createPacketPool's fresh defaults for a
  // slot that was never allocated) — hash.ts already excludes them (§5.1).

  // adjacency: rebuilt from links in one pass (§6.2) — as derived as routing.
  const adjacency: LinkId[][] = Array.from({ length: nodeCount }, () => []);
  for (const link of links) {
    adjacency[link.a].push(link.id);
    adjacency[link.b].push(link.id);
  }

  return {
    config,
    tick,
    rngState,
    nodes,
    links,
    adjacency,
    routing: new Int16Array(nodeCount * nodeCount),
    routingDirty: true, // §6.2: consumed by the next tick() call
    routingEverComputed: false, // §12.6: this World object has never computed
                                // its own table yet — forces one full,
                                // synchronous rebuild before any staging
                                // (T3's "first tick rebuilds routing" contract)
    routingStage: null,
    packets,
    freeList,
    freeCount,
    activeBursts,
    stats,
  };
}
