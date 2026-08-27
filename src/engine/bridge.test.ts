// T9 — render math (thin). §10 table: packet xyz correct at both endpoints of
// a link traversal; packetSize=0 for unoccupied slots; packetCount equals
// the high-water mark.
import { describe, expect, it } from 'vitest';
import { createWorld } from '../sim/world';
import { allocPacket } from '../sim/packets';
import { PacketStatus } from '../sim/types';
import type { SimConfig } from '../sim/types';
import { createRenderBuffers, fillBuffers } from './bridge';

function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    seed: 1,
    tickRate: 30,
    nodeCount: 2,
    topology: 'ring-hub',
    trafficRate: 0,
    packetTtl: 24,
    packetMaxAge: 600,
    snapshotInterval: 60,
    snapshotBudgetBytes: 67_108_864,
    maxPackets: 8,
    ...overrides,
  };
}

describe('T9 bridge.fillBuffers', () => {
  it('computes packet xyz at both link endpoints, zeroes unoccupied slots, tracks high-water', () => {
    const world = createWorld(makeConfig());
    expect(world.links.length).toBe(1);
    const link = world.links[0];
    const buffers = createRenderBuffers(world);

    const id = allocPacket(world);
    expect(id).not.toBe(-1);
    const p = world.packets;
    p.src[id] = link.a;
    p.dst[id] = link.b;
    p.status[id] = PacketStatus.InFlight;
    p.currentLink[id] = link.id;
    p.fromNode[id] = link.a;
    p.progressTicks[id] = 0;

    // At progressTicks 0, the packet sits exactly at the `a` endpoint.
    fillBuffers(world, buffers);
    let curr = buffers.packetPos[1];
    expect(curr[id * 3]).toBeCloseTo(buffers.nodePos[link.a * 3]);
    expect(curr[id * 3 + 1]).toBeCloseTo(buffers.nodePos[link.a * 3 + 1]);
    expect(curr[id * 3 + 2]).toBeCloseTo(buffers.nodePos[link.a * 3 + 2]);
    expect(buffers.packetSize[id]).toBe(1);
    expect(buffers.packetCount).toBe(world.packets.highWater);

    // At progressTicks === effectiveLatency (traversal complete), the packet
    // sits exactly at the `b` endpoint.
    p.progressTicks[id] = link.baseLatency;
    fillBuffers(world, buffers);
    curr = buffers.packetPos[1];
    expect(curr[id * 3]).toBeCloseTo(buffers.nodePos[link.b * 3]);
    expect(curr[id * 3 + 1]).toBeCloseTo(buffers.nodePos[link.b * 3 + 1]);
    expect(curr[id * 3 + 2]).toBeCloseTo(buffers.nodePos[link.b * 3 + 2]);

    // Unoccupied slots (never allocated) stay size 0, even though they fall
    // under the high-water mark once a higher-id slot is used.
    const higherId = allocPacket(world);
    expect(higherId).toBeGreaterThan(id);
    p.status[higherId] = PacketStatus.Queued; // occupied, but not in flight
    fillBuffers(world, buffers);
    expect(buffers.packetSize[higherId]).toBe(0);
    expect(buffers.packetCount).toBe(world.packets.highWater);
    expect(buffers.packetCount).toBeGreaterThan(higherId);
  });
});
