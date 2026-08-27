import { MAX_BASE_LATENCY } from './graph';
import type { LinkStatus, NodeId, World } from './types';

// §11 item 5 / §12.6 task 2: measured topology-event recompute stutter
// (36-47ms, tick containing a full sweep — see PHASE_6_REPORT.md) exceeded
// the ~30ms gate, so this trips. 100 destinations/tick spreads a 500-node
// sweep over ~5 ticks instead of one. Named per §13 invariant 6.
export const STAGED_DESTS_PER_TICK = 100;

// Per-destination Dijkstra via a bucket queue (Dial's algorithm) — not a
// comparison heap (§5.3). routing[v*N+d] = parent of v in d's shortest-path
// tree, i.e. the next hop when standing at v and walking toward d.
//
// Down links/nodes are excluded entirely. Ties break toward the lower
// neighbor NodeId (enforced inline in the relax step below, independent of
// bucket-pop order — see the comment on RoutingBuffers for why that's fine).

export function statusPenalty(status: LinkStatus): number {
  return status === 'degraded' ? 2 : 1; // 'down' links are never traversed
}

const INF = 0x7fffffff;

// Buckets MUST be "preallocated once at world creation and reused across
// destinations and sweeps" (§5.1). World's shape is frozen (§4.6) and cannot
// carry scratch fields, so this cache is keyed by World object identity
// instead: first use per world allocates once (config, and therefore N, is
// immutable for a world's lifetime — §4.2), every later recompute on that
// same world reuses the same buffers. A second, independent World (e.g. T1's
// two-worlds-in-parallel test) gets its own entry; nothing is shared.
//
// bucketHead[k] points to an ENTRY index, not a node id directly — a node
// can be inserted more than once as its distance improves (decrease-key),
// and giving each insertion its own entry (rather than reusing one link
// slot per node) is what keeps an older bucket's chain intact after a node
// gets re-inserted into a better one. Reusing a single per-node "next"
// pointer across two simultaneous memberships silently corrupts the older
// chain — the entries after the re-inserted node in that old bucket become
// permanently unreachable.
//
// nbr* is a flattened (CSR) adjacency list, built once — topology (which
// nodes connect to which) never changes for a world's lifetime, only status
// does. nbrWeight/nbrExcluded are refreshed once per recomputeRouting call
// (§5.2 step 3 fires this only on topology-affecting events), not once per
// destination: the 500-destination sweep was spending its time re-deriving
// "is this edge usable, and at what weight" — a string comparison and an
// object property chase — 2×|E| times over, instead of the 2×|E| times it
// actually needs to happen per sweep.
interface RoutingBuffers {
  dist: Int32Array;
  parent: Int32Array;
  visited: Uint8Array;
  bucketHead: Int32Array; // bucket index -> entry index, or -1
  entryNode: Int32Array; // entry index -> node id
  entryNext: Int32Array; // entry index -> next entry index in this bucket, or -1
  entryCount: number; // next free entry slot; reset to 0 each destination
  touched: number[]; // reused scratch list of touched bucket indices
  nbrStart: Int32Array; // size N+1, CSR row offsets — built once
  nbrNode: Int32Array; // size 2E, neighbor node id per CSR slot — built once
  nbrLinkId: Int32Array; // size 2E, source link id per CSR slot — built once
  nbrWeight: Int32Array; // size 2E, refreshed each recomputeRouting call
  nbrExcluded: Uint8Array; // size 2E, refreshed each recomputeRouting call
  builtForDigest: number; // staleness guard — see buffersFor()
}

// Cheap structural digest of "which nodes connect to which" (a/b/id only —
// never status/capacity, which legitimately change every call). O(E), same
// cost class as the per-call status refresh this guards against redoing
// unnecessarily, so checking it first is free relative to skipping a rebuild.
function topologyDigest(world: World): number {
  let d = 0;
  for (const link of world.links) d = (d * 31 + link.a * 7919 + link.b * 104729 + link.id) | 0;
  return d;
}

const bucketCache = new WeakMap<World, RoutingBuffers>();

function maxEdgeWeight(): number {
  return MAX_BASE_LATENCY * 2; // × the largest status penalty (degraded)
}

function buildCsr(world: World, n: number): Pick<RoutingBuffers, 'nbrStart' | 'nbrNode' | 'nbrLinkId'> {
  const degree = new Int32Array(n);
  for (const link of world.links) {
    degree[link.a]++;
    degree[link.b]++;
  }
  const nbrStart = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) nbrStart[i + 1] = nbrStart[i] + degree[i];
  const total = nbrStart[n];
  const nbrNode = new Int32Array(total);
  const nbrLinkId = new Int32Array(total);
  const cursor = nbrStart.slice(0, n);
  for (const link of world.links) {
    nbrNode[cursor[link.a]] = link.b;
    nbrLinkId[cursor[link.a]] = link.id;
    cursor[link.a]++;
    nbrNode[cursor[link.b]] = link.a;
    nbrLinkId[cursor[link.b]] = link.id;
    cursor[link.b]++;
  }
  return { nbrStart, nbrNode, nbrLinkId };
}

function buffersFor(world: World): RoutingBuffers {
  const digest = topologyDigest(world);
  const cached = bucketCache.get(world);
  // §1.3 Non-Goals: v1 topologies are generated, not edited — world.links
  // never changes shape after createWorld in the real app, so this check
  // never trips there. It exists so a test that hand-builds a topology by
  // overwriting world.links post-creation (as T4's own "hand-built graphs"
  // approach does) doesn't silently read a CSR built for a different one.
  if (cached && cached.builtForDigest === digest) return cached;

  const n = world.config.nodeCount;
  const maxBucket = maxEdgeWeight() * Math.max(1, n - 1) + 1;
  const csr = buildCsr(world, n);
  const total = csr.nbrNode.length;
  // Worst case, every relax attempt across a run inserts: at most 2×|E|
  // (each settled node explores its full degree once; sum of degrees = 2E)
  // plus one for the source. A generous margin costs a few KB.
  const maxEntries = total + n + 8;
  const buf: RoutingBuffers = {
    dist: new Int32Array(n),
    parent: new Int32Array(n),
    visited: new Uint8Array(n),
    bucketHead: new Int32Array(maxBucket).fill(-1),
    entryNode: new Int32Array(maxEntries),
    entryNext: new Int32Array(maxEntries),
    entryCount: 0,
    touched: [],
    ...csr,
    nbrWeight: new Int32Array(total),
    nbrExcluded: new Uint8Array(total),
    builtForDigest: digest,
  };
  bucketCache.set(world, buf);
  return buf;
}

// Refreshes nbrWeight/nbrExcluded from current link/node status — O(E), once
// per recomputeRouting call, not once per destination.
function refreshCsrValues(world: World, buf: RoutingBuffers): void {
  const total = buf.nbrNode.length;
  for (let i = 0; i < total; i++) {
    const link = world.links[buf.nbrLinkId[i]];
    const down = link.status === 'down' || world.nodes[buf.nbrNode[i]].status === 'down';
    buf.nbrExcluded[i] = down ? 1 : 0;
    buf.nbrWeight[i] = down ? 0 : link.baseLatency * statusPenalty(link.status);
  }
}

function insert(buf: RoutingBuffers, bucket: number, node: number): void {
  const entry = buf.entryCount++;
  buf.entryNode[entry] = node;
  buf.entryNext[entry] = buf.bucketHead[bucket];
  buf.bucketHead[bucket] = entry;
  buf.touched.push(bucket);
}

function dijkstraFillColumn(world: World, dst: NodeId, buf: RoutingBuffers): void {
  const n = world.config.nodeCount;
  buf.dist.fill(INF, 0, n);
  buf.parent.fill(-1, 0, n);
  buf.visited.fill(0, 0, n);
  buf.touched.length = 0;
  buf.entryCount = 0;

  if (world.nodes[dst].status === 'down') return; // unreachable column, left all -1/INF

  buf.dist[dst] = 0;
  insert(buf, 0, dst);

  let settled = 0;
  const maxBucket = buf.bucketHead.length - 1;
  for (let k = 0; k <= maxBucket && settled < n; k++) {
    let entry = buf.bucketHead[k];
    while (entry !== -1) {
      const next = buf.entryNext[entry];
      const node = buf.entryNode[entry];
      if (!buf.visited[node]) {
        buf.visited[node] = 1;
        settled++;
        const end = buf.nbrStart[node + 1];
        for (let idx = buf.nbrStart[node]; idx < end; idx++) {
          if (buf.nbrExcluded[idx]) continue;
          const neighbor = buf.nbrNode[idx];
          const nd = k + buf.nbrWeight[idx];
          if (nd < buf.dist[neighbor]) {
            buf.dist[neighbor] = nd;
            buf.parent[neighbor] = node;
            insert(buf, nd, neighbor);
          } else if (nd === buf.dist[neighbor] && node < buf.parent[neighbor]) {
            buf.parent[neighbor] = node; // lower-id tie-break; dist unchanged
          }
        }
      }
      entry = next;
    }
  }
  for (let i = 0; i < buf.touched.length; i++) buf.bucketHead[buf.touched[i]] = -1;
}

export function recomputeRouting(world: World): void {
  const n = world.config.nodeCount;
  const buf = buffersFor(world);
  refreshCsrValues(world, buf);
  for (let d = 0; d < n; d++) {
    dijkstraFillColumn(world, d, buf);
    for (let v = 0; v < n; v++) world.routing[v * n + d] = buf.parent[v];
  }
}

export function nextHop(world: World, at: NodeId, dst: NodeId): NodeId | -1 {
  if (at === dst) return -1;
  return world.routing[at * world.config.nodeCount + dst];
}

// §12.6 task 2 — staged recompute. `world.routing` (the LIVE table packets
// forward against) is left untouched until the whole sweep finishes; only
// then is it bulk-swapped in one shot. Every intermediate tick therefore
// still forwards against a fully self-consistent (if stale) table — never a
// half-old/half-new mix, which is what keeps the §5.3 loop-freedom argument
// ("every node reads the same tree" for a given destination) intact.
export function beginOrRestartRoutingStage(world: World): void {
  const n = world.config.nodeCount;
  world.routingStage = { shadow: new Int16Array(n * n), nextDest: 0 };
}

export function isRoutingStageActive(world: World): boolean {
  return world.routingStage !== null;
}

// Advances up to STAGED_DESTS_PER_TICK columns. Status is snapshotted once,
// at the FIRST column of a stage — not per-tick — so the whole sweep reads
// one consistent status, exactly as the non-staged recomputeRouting does; a
// new topology event mid-stage calls beginOrRestartRoutingStage again
// (world.ts step 3), which re-snapshots status and restarts from column 0,
// so an in-progress stage's frozen status is always "as of its own start,"
// never older.
export function advanceRoutingStage(world: World): void {
  const stage = world.routingStage;
  if (!stage) return;
  const n = world.config.nodeCount;
  const buf = buffersFor(world);
  if (stage.nextDest === 0) refreshCsrValues(world, buf);

  const end = Math.min(n, stage.nextDest + STAGED_DESTS_PER_TICK);
  for (let d = stage.nextDest; d < end; d++) {
    dijkstraFillColumn(world, d, buf);
    for (let v = 0; v < n; v++) stage.shadow[v * n + d] = buf.parent[v];
  }
  stage.nextDest = end;

  if (stage.nextDest >= n) {
    world.routing.set(stage.shadow);
    world.routingStage = null;
  }
}
