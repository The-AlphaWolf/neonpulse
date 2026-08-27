import { rngNext } from './rng';
import { allocPacket } from './packets';
import { DropReason, PacketStatus } from './types';
import type { World } from './types';

// Deterministic packet spawn schedule from seed + config. "Poisson-ish": a
// per-node Bernoulli trial (rngNext() < p) approximates Poisson(trafficRate)
// in aggregate for small p over many nodes — genuine Poisson sampling needs
// Math.log/exp, which §4.9 forbids in sim/.
export function spawnTraffic(world: World): void {
  const n = world.config.nodeCount;
  const baseRate = world.config.trafficRate / Math.max(1, n);

  for (let src = 0; src < n; src++) {
    const node = world.nodes[src];
    if (node.status !== 'up') continue;
    if (node.queueCount >= node.queueCapacity) continue; // no room to spawn here this tick

    let rate = baseRate;
    for (const burst of world.activeBursts) {
      if (burst.srcRegion === src && burst.untilTick > world.tick) rate *= burst.multiplier;
    }
    if (rngNext(world) >= rate) continue;

    // Uniform destination among the other nodes.
    let dst = src;
    if (n > 1) {
      dst = Math.floor(rngNext(world) * (n - 1));
      if (dst >= src) dst++;
    } else {
      continue; // no other node to address
    }

    const id = allocPacket(world);
    if (id === -1) continue; // pool exhausted: spawn refusal, not a crash (§11 item 2)

    const p = world.packets;
    p.src[id] = src;
    p.dst[id] = dst;
    p.status[id] = PacketStatus.Queued;
    p.currentLink[id] = -1;
    p.progressTicks[id] = 0;
    p.fromNode[id] = src;
    p.hops[id] = 0;
    p.ttl[id] = world.config.packetTtl;
    p.bornAt[id] = world.tick;
    p.diedAt[id] = -1;
    p.dropReason[id] = DropReason.None;

    node.queue[(node.queueHead + node.queueCount) % node.queueCapacity] = id;
    node.queueCount++;

    world.stats.spawned++;
    world.stats.queued++;
  }
}
