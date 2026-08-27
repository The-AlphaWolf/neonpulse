import { rngNext } from './rng';
import type { SimConfig, SimLink, SimNode, World } from './types';

// Tunable feel constants (invariant §13.6) — one named block, not inline literals.
const QUEUE_CAPACITY = 128; // small power of two, per §4.3
const GRID_SPACING = 4;
const LATENCY_DISTANCE_SCALE = 4;
export const MAX_BASE_LATENCY = 16; // keeps Dial's bucket count (maxWeight × V) small, §5.3
const LINK_CAPACITY_BY_KIND: Record<SimNode['kind'], number> = { core: 40, edge: 20, leaf: 10 };
const SCALE_FREE_SEED_SIZE = 3;
const SCALE_FREE_ATTACH = 4; // new edges per node joining the graph — tuned so N=500 lands near the §1.4 scale target of ~2,000 links
const RING_SPOKE_TARGET = 8; // roughly this many hub spokes regardless of N

// Positions may use trigonometry; any value that enters World MUST be
// integer-quantized (§4.9) — baseLatency above all, but positions too so
// nothing here becomes an unquantized simulation-relevant value later.
function quantize(v: number): number {
  return Math.round(v);
}

function circlePosition(i: number, count: number, radius: number): { x: number; y: number; z: number } {
  const theta = (i / Math.max(1, count)) * 2 * Math.PI; // Math.PI is an exact spec'd constant, not a computed transcendental
  return { x: quantize(radius * Math.cos(theta)), y: quantize(radius * Math.sin(theta)), z: 0 };
}

// baseLatency derives from inter-node distance (§4.9): Math.sqrt is one of the
// five exactly-specified operations, so this is safe outside topology layout too.
function latencyFromDistance(dx: number, dy: number, dz: number): number {
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const lat = Math.round(dist / LATENCY_DISTANCE_SCALE);
  return Math.max(1, Math.min(MAX_BASE_LATENCY, lat));
}

function makeNode(id: number, x: number, y: number, z: number): SimNode {
  return {
    id,
    x: quantize(x),
    y: quantize(y),
    z: quantize(z),
    status: 'up',
    kind: 'leaf', // reclassified once final degree is known
    queue: new Int32Array(QUEUE_CAPACITY),
    queueHead: 0,
    queueCount: 0,
    queueCapacity: QUEUE_CAPACITY,
    processedThisTick: 0,
  };
}

class EdgeBuilder {
  readonly links: SimLink[] = [];
  private readonly seen = new Set<number>();

  constructor(private readonly nodes: SimNode[]) {}

  add(a: number, b: number): void {
    if (a === b) return;
    const key = a < b ? a * 100000 + b : b * 100000 + a;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const na = this.nodes[a];
    const nb = this.nodes[b];
    const baseLatency = latencyFromDistance(na.x - nb.x, na.y - nb.y, na.z - nb.z);
    this.links.push({
      id: this.links.length,
      a,
      b,
      status: 'up',
      baseLatency,
      capacity: 0, // filled once node kind is known (second pass)
      admittedAB: 0,
      admittedBA: 0,
      utilAB: 0,
      utilBA: 0,
      overloadTicks: 0,
    });
  }

  degree(nodeId: number): number {
    let d = 0;
    for (const l of this.links) if (l.a === nodeId || l.b === nodeId) d++;
    return d;
  }
}

function buildGrid(nodes: SimNode[], edges: EdgeBuilder): void {
  const n = nodes.length;
  const side = Math.max(1, Math.ceil(Math.sqrt(n)));
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / side);
    const col = i % side;
    const right = row * side + (col + 1);
    const down = (row + 1) * side + col;
    if (col + 1 < side && right < n) edges.add(i, right);
    if (down < n) edges.add(i, down);
  }
}

function buildRingHub(nodes: SimNode[], edges: EdgeBuilder): void {
  const n = nodes.length;
  if (n <= 1) return;
  const ringSize = n - 1; // node 0 is the hub
  for (let i = 1; i <= ringSize; i++) {
    const next = i === ringSize ? 1 : i + 1;
    if (ringSize >= 2) edges.add(i, next);
  }
  const spokeStep = Math.max(1, Math.floor(ringSize / RING_SPOKE_TARGET));
  for (let i = 1; i <= ringSize; i += spokeStep) edges.add(0, i);
}

// Preferential attachment (Barabási–Albert): a small seed clique, then each
// new node attaches SCALE_FREE_ATTACH edges to existing nodes drawn from a
// "repeated id" pool sized by current degree — the standard trick that turns
// weighted-by-degree sampling into a uniform pick. Uses world's own rng
// (rngNext), the only randomness source in sim/.
function buildScaleFree(nodes: SimNode[], edges: EdgeBuilder, world: World): void {
  const n = nodes.length;
  const seedSize = Math.min(SCALE_FREE_SEED_SIZE, n);
  for (let i = 0; i < seedSize; i++) {
    for (let j = i + 1; j < seedSize; j++) edges.add(i, j);
  }
  const pool: number[] = [];
  for (let i = 0; i < seedSize; i++) {
    const d = Math.max(1, edges.degree(i));
    for (let k = 0; k < d; k++) pool.push(i);
  }
  for (let i = seedSize; i < n; i++) {
    const attach = Math.min(SCALE_FREE_ATTACH, i);
    const targets = new Set<number>();
    let guard = 0;
    while (targets.size < attach && guard < attach * 20 + 10) {
      guard++;
      const pick = pool.length > 0 ? pool[Math.floor(rngNext(world) * pool.length)] : Math.floor(rngNext(world) * i);
      if (pick !== i) targets.add(pick);
    }
    for (const t of targets) {
      edges.add(i, t);
      pool.push(i, t);
    }
  }
}

export function generateTopology(config: SimConfig, world: World): void {
  const n = config.nodeCount;
  const nodes: SimNode[] = new Array(n);
  const radius = Math.max(GRID_SPACING, n * 1.5);

  for (let i = 0; i < n; i++) {
    if (config.topology === 'grid') {
      const side = Math.max(1, Math.ceil(Math.sqrt(n)));
      nodes[i] = makeNode(i, (i % side) * GRID_SPACING, Math.floor(i / side) * GRID_SPACING, 0);
    } else {
      const pos = circlePosition(i, n, radius);
      nodes[i] = makeNode(i, pos.x, pos.y, pos.z);
    }
  }

  const edges = new EdgeBuilder(nodes);
  if (config.topology === 'grid') buildGrid(nodes, edges);
  else if (config.topology === 'ring-hub') buildRingHub(nodes, edges);
  else buildScaleFree(nodes, edges, world);

  const adjacency: number[][] = Array.from({ length: n }, () => []);
  for (const link of edges.links) {
    adjacency[link.a].push(link.id);
    adjacency[link.b].push(link.id);
  }

  for (let i = 0; i < n; i++) {
    const degree = adjacency[i].length;
    nodes[i].kind = degree >= 4 ? 'core' : degree >= 2 ? 'edge' : 'leaf';
  }
  for (const link of edges.links) {
    link.capacity = Math.min(LINK_CAPACITY_BY_KIND[nodes[link.a].kind], LINK_CAPACITY_BY_KIND[nodes[link.b].kind]);
  }

  world.nodes = nodes;
  world.links = edges.links;
  world.adjacency = adjacency;
}
