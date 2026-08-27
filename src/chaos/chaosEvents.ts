// §7.2: pure constructors, all return SimEvent[]. Appended to the same
// EventLog as user actions — chaos is replayable for free (§7.1). chaos/ may
// import sim/ only (§2.3).
import type { LinkId, NodeId, SimEvent, Tick, World } from '../sim/types';

const REGION_OUTAGE_RECOVER_DELAY: Tick = 100; // named constant, not an inline literal (§13.6)

export function nodeFail(tick: Tick, id: NodeId): SimEvent[] {
  return [{ tick, type: 'node:fail', nodeId: id }];
}

export function nodeRecover(tick: Tick, id: NodeId): SimEvent[] {
  return [{ tick, type: 'node:recover', nodeId: id }];
}

export function linkDown(tick: Tick, id: LinkId): SimEvent[] {
  return [{ tick, type: 'link:down', linkId: id }];
}

export function linkUp(tick: Tick, id: LinkId): SimEvent[] {
  return [{ tick, type: 'link:up', linkId: id }];
}

export function linkDegrade(tick: Tick, id: LinkId, factor: number): SimEvent[] {
  return [{ tick, type: 'link:degrade', linkId: id, factor }];
}

export function trafficBurst(tick: Tick, src: NodeId, multiplier: number, duration: Tick): SimEvent[] {
  return [{ tick, type: 'traffic:burst', srcRegion: src, multiplier, duration }];
}

// BFS from `center` out to `radius` hops over the world's CURRENT topology
// (reads world.adjacency/links only — never rngNext, never mutates world:
// generation must not perturb sim randomness, §7.1). Fails every node found,
// recovers them all REGION_OUTAGE_RECOVER_DELAY ticks later.
export function regionOutage(world: World, tick: Tick, center: NodeId, radius: number): SimEvent[] {
  const visited = new Set<NodeId>([center]);
  let frontier = [center];
  for (let hop = 0; hop < radius; hop++) {
    const next: NodeId[] = [];
    for (const node of frontier) {
      for (const linkId of world.adjacency[node]) {
        const link = world.links[linkId];
        const other = link.a === node ? link.b : link.a;
        if (!visited.has(other)) {
          visited.add(other);
          next.push(other);
        }
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }

  const ids = [...visited].sort((a, b) => a - b); // deterministic emission order
  const events: SimEvent[] = [];
  for (const id of ids) events.push({ tick, type: 'node:fail', nodeId: id });
  for (const id of ids) events.push({ tick: tick + REGION_OUTAGE_RECOVER_DELAY, type: 'node:recover', nodeId: id });
  return events;
}
