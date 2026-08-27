// Single source of truth for every shared sim interface. RFC IMPLEMENTATION_SPEC_FINAL.md §4, verbatim.
// Plain data only — JSON-serializable-shaped, no methods, no classes.

// ── §4.1 Identity types ─────────────────────────────────────────────────
export type NodeId = number; // dense indices 0..N-1: array-backed storage, SoA buffers. NOT strings/uuids.
export type LinkId = number;
export type PacketId = number;
export type Tick = number; // integer simulation time

// ── §4.2 Configuration — immutable after createWorld ────────────────────
export interface SimConfig {
  seed: number;
  tickRate: number; // ticks per second, default 30
  nodeCount: number;
  topology: 'scale-free' | 'ring-hub' | 'grid';
  trafficRate: number; // mean packet spawns per tick
  packetTtl: number; // max hops before drop
  packetMaxAge: Tick; // max ticks alive before drop, default 600
  snapshotInterval: number; // K ticks between snapshots. Derived, not tuned:
                            // K = floor(250 / measuredTickMs) (§6.5). Tick cost is
                            // machine-dependent (~0.4-0.6ms/tick observed at target scale
                            // across runs) — see PHASE_2_REPORT.md for the recorded
                            // measurement and resulting K; re-measure per machine, don't
                            // hard-code a figure from one run here.
  snapshotBudgetBytes: number; // snapshot store memory ceiling, default 67_108_864 (64 MB)
  maxPackets: number; // pool size / hard cap, default 10_000
}

// ── §4.3 Topology ────────────────────────────────────────────────────────
export type NodeStatus = 'up' | 'down' | 'degraded';
export type LinkStatus = 'up' | 'down' | 'degraded';

export interface SimNode {
  id: NodeId;
  x: number;
  y: number;
  z: number; // fixed layout position, computed at world creation
  status: NodeStatus;
  kind: 'core' | 'edge' | 'leaf'; // affects capacity + render size
  queue: Int32Array; // fixed-size RING BUFFER of PacketId, length queueCapacity
  queueHead: number; // ring read cursor
  queueCount: number; // occupancy; queue-full when === queueCapacity
  queueCapacity: number; // small power of two, default 128
  processedThisTick: number;
}

export interface SimLink {
  id: LinkId;
  a: NodeId;
  b: NodeId; // bidirectional
  status: LinkStatus;
  baseLatency: number; // INTEGER ticks to traverse when uncongested
  capacity: number; // packets admitted per tick, PER DIRECTION
  // Direction AB = travelling a→b, BA = b→a.
  admittedAB: number;
  admittedBA: number; // reset each tick
  utilAB: number;
  utilBA: number; // rolling 0..1 EMA per direction
  overloadTicks: number; // consecutive ticks over the §7.3 cascade threshold; resets otherwise
}

// ── §4.4 Packets — pooled, structure of arrays ──────────────────────────
// Ordinals, not string unions. Frozen const objects rather than `const enum`:
// isolatedModules under Vite/esbuild does not compile a cross-file `const enum`.
export const PacketStatus = { Pooled: 0, Queued: 1, InFlight: 2, Delivered: 3, Dropped: 4 } as const;
export const DropReason = { None: 0, Ttl: 1, QueueFull: 2, NoRoute: 3, NodeDown: 4 } as const;
export type PacketStatus = (typeof PacketStatus)[keyof typeof PacketStatus];
export type DropReason = (typeof DropReason)[keyof typeof DropReason];

// index === PacketId throughout. Allocated once at createWorld, never resized.
export interface PacketPool {
  capacity: number; // === config.maxPackets
  highWater: number; // highest occupied slot + 1; drives InstancedMesh.count
  src: Int32Array;
  dst: Int32Array;
  status: Uint8Array; // PacketStatus ordinal
  currentLink: Int32Array; // -1 when queued at a node
  progressTicks: Int32Array; // INTEGER ticks elapsed on currentLink
  fromNode: Int32Array; // travel direction on currentLink
  hops: Int32Array;
  ttl: Int32Array;
  bornAt: Int32Array; // also the age-based TTL reference
  diedAt: Int32Array; // -1 while alive
  dropReason: Uint8Array; // DropReason ordinal
}

// Read-only view, materialized ON DEMAND for the Inspector and tests only.
// The simulation MUST NOT allocate one on any per-tick path.
export interface PacketView {
  id: PacketId;
  src: NodeId;
  dst: NodeId;
  status: PacketStatus;
  currentLink: LinkId | -1;
  progressTicks: number;
  fromNode: NodeId;
  hops: number;
  ttl: number;
  bornAt: Tick;
  diedAt: Tick | -1;
  dropReason: DropReason;
}

// ── §4.5 Events — the ONLY inputs to the simulation; event-sourced ──────
export type SimEvent =
  | { tick: Tick; type: 'node:fail'; nodeId: NodeId }
  | { tick: Tick; type: 'node:recover'; nodeId: NodeId }
  | { tick: Tick; type: 'link:down'; linkId: LinkId }
  | { tick: Tick; type: 'link:up'; linkId: LinkId }
  | { tick: Tick; type: 'link:degrade'; linkId: LinkId; factor: number } // capacity × factor
  | { tick: Tick; type: 'traffic:burst'; srcRegion: NodeId; multiplier: number; duration: Tick };

// ── §4.6 World state ─────────────────────────────────────────────────────
export interface World {
  config: SimConfig;
  tick: Tick;
  rngState: number; // PRNG state is part of world state — required for replay
  nodes: SimNode[]; // index === NodeId
  links: SimLink[]; // index === LinkId
  adjacency: LinkId[][]; // DERIVED from links, NOT SNAPSHOTTED. Node → incident links.
  routing: Int16Array; // DERIVED CACHE, NOT SNAPSHOTTED. Flattened [src*N+dst] -> NodeId | -1.
  routingDirty: boolean; // set by topology events and by deserialize; consumed by tick
  // §12.6/§11 item 5 (gate tripped — measured topology-event stutter exceeded
  // ~30ms, see PHASE_6_REPORT.md): whether THIS World object has completed at
  // least one full synchronous recomputeRouting. False on a fresh deserialize
  // even for a World mid-run — a restored object has never itself computed
  // its routing table. Not snapshotted, same reasoning as routing/adjacency.
  routingEverComputed: boolean;
  // Non-null while a staged recompute (routing.ts) is spreading a sweep over
  // several ticks. DERIVED CACHE, NOT SNAPSHOTTED — Timeline.onTick MUST NOT
  // capture a snapshot while this is non-null (timeMachine/timeline.ts), which
  // is what keeps every snapshot boundary equivalent to "no stage running" and
  // therefore keeps replay bit-identical to live without snapshotting progress.
  routingStage: RoutingStageState | null;
  packets: PacketPool; // SoA columns, index === PacketId
  freeList: Int32Array; // pooled slot indices, used as a stack
  freeCount: number; // live length of freeList
  activeBursts: { untilTick: Tick; srcRegion: NodeId; multiplier: number }[];
  stats: WorldStats;
}

// §12.6: shadow next-hop table for a staged recompute. Same shape as
// `routing`; columns fill in destination by destination and get bulk-swapped
// into `world.routing` only once every destination is done (§11 item 5).
export interface RoutingStageState {
  shadow: Int16Array;
  nextDest: number; // next destination column to compute, in [0, nodeCount]
}

export interface WorldStats {
  spawned: number;
  delivered: number;
  dropped: number;
  inFlight: number;
  queued: number; // maintained counter; completes the T5 conservation identity
  avgLatencyTicks: number; // exponential moving average
}

// ── §4.7 Time Machine types ──────────────────────────────────────────────
export interface Snapshot {
  tick: Tick;
  state: Uint8Array; // binary packet columns + JSON nodes/links via serialize.ts; excludes derived state
  bytes: number; // state.byteLength, for budget accounting
  hash: number; // hash(world) at capture time — replay verification
}

// ── §4.8 Incidents — derived, NOT part of World; UI-facing ──────────────
export interface Incident {
  // DERIVED, not a counter: id = hash(startTick, kindOrdinal, primarySubjectId).
  id: number;
  kind: 'node-outage' | 'link-outage' | 'congestion-collapse' | 'cascade' | 'packet-storm';
  severity: 1 | 2 | 3;
  startTick: Tick;
  endTick: Tick | -1; // -1 = ongoing
  subjects: { nodes: NodeId[]; links: LinkId[] };
  summary: string;
}
