// §6.2 / §6.5: budgeted, banded snapshot store. Retention is governed by a
// memory budget, not a snapshot count; recent snapshots are kept at every K
// ticks, older ones at every 4K, oldest at every 16K — band spacings and
// per-band counts are named constants here, the ladder's tuning surface.
// The tick-0 snapshot is pinned and never evicted.
import { hash } from '../sim/hash';
import { serialize } from '../sim/serialize';
import type { SimConfig, Snapshot, Tick, World } from '../sim/types';

const BAND_B_MULTIPLE = 4; // band B spacing = 4K
const BAND_C_MULTIPLE = 16; // band C spacing = 16K
const BAND_CAPACITY = 32; // snapshots retained per band

export class SnapshotStore {
  private readonly budgetBytes: number;
  private pinned0: Snapshot | null = null;
  private bandA: Snapshot[] = []; // ascending tick order, spacing K
  private bandB: Snapshot[] = []; // spacing 4K
  private bandC: Snapshot[] = []; // spacing 16K
  // World.config is immutable for a world's lifetime (§4.2) and the same
  // object every capture call for one lineage — captured once here so
  // Timeline.seek can hand it to deserialize without a second owner existing
  // (§6.2: "config lives once in the SnapshotStore").
  private config: SimConfig | null = null;

  constructor(budgetBytes: number) {
    this.budgetBytes = budgetBytes;
  }

  capture(world: World): void {
    this.config ??= world.config;
    const state = serialize(world);
    const snap: Snapshot = { tick: world.tick, state, bytes: state.byteLength, hash: hash(world) };

    if (world.tick === 0) {
      this.pinned0 = snap;
      return;
    }

    this.bandA.push(snap);
    this.demote(world.config.snapshotInterval);
    this.enforceBudget();
  }

  // Demotion happens on capture: when a band overflows, its oldest entry is
  // either promoted into the next band (if it lands on that band's boundary)
  // or dropped (§6.5).
  private demote(k: number): void {
    while (this.bandA.length > BAND_CAPACITY) {
      const oldest = this.bandA.shift()!;
      if (oldest.tick % (k * BAND_B_MULTIPLE) === 0) this.bandB.push(oldest);
    }
    while (this.bandB.length > BAND_CAPACITY) {
      const oldest = this.bandB.shift()!;
      if (oldest.tick % (k * BAND_C_MULTIPLE) === 0) this.bandC.push(oldest);
    }
    while (this.bandC.length > BAND_CAPACITY) {
      this.bandC.shift(); // oldest of all bands — dropped permanently
    }
  }

  // Backstop: the banded ladder is sized to fit the budget at the expected
  // snapshot size (§6.5), but load-dependent size drift shouldn't be able to
  // blow it. Evicts oldest-first, never touching the pinned tick-0 snapshot.
  private enforceBudget(): void {
    while (this.bytesUsed() > this.budgetBytes) {
      if (this.bandC.length) this.bandC.shift();
      else if (this.bandB.length) this.bandB.shift();
      else if (this.bandA.length) this.bandA.shift();
      else break;
    }
  }

  nearestAtOrBefore(tick: Tick): Snapshot | null {
    let best: Snapshot | null = null;
    for (const s of this.bandA) if (s.tick <= tick && (!best || s.tick > best.tick)) best = s;
    for (const s of this.bandB) if (s.tick <= tick && (!best || s.tick > best.tick)) best = s;
    for (const s of this.bandC) if (s.tick <= tick && (!best || s.tick > best.tick)) best = s;
    if (this.pinned0 && this.pinned0.tick <= tick && (!best || this.pinned0.tick > best.tick)) best = this.pinned0;
    return best;
  }

  truncateAfter(tick: Tick): void {
    this.bandA = this.bandA.filter((s) => s.tick <= tick);
    this.bandB = this.bandB.filter((s) => s.tick <= tick);
    this.bandC = this.bandC.filter((s) => s.tick <= tick);
    // pinned0 is tick 0 and never affected — a truncate target is never negative.
  }

  // Oldest retained snapshot tick — the floor below which a seek falls back
  // to a full replay from tick 0. Reports 0 while the ladder hasn't
  // accumulated anything yet, since tick-0 is retained regardless.
  windowStart(): Tick {
    if (this.bandC.length) return this.bandC[0].tick;
    if (this.bandB.length) return this.bandB[0].tick;
    if (this.bandA.length) return this.bandA[0].tick;
    return 0;
  }

  // Floor of band A — the <=250ms-at-derived-K fast-seek region (§6.5).
  fastWindowStart(): Tick {
    return this.bandA.length ? this.bandA[0].tick : 0;
  }

  bytesUsed(): number {
    let total = this.pinned0 ? this.pinned0.bytes : 0;
    for (const s of this.bandA) total += s.bytes;
    for (const s of this.bandB) total += s.bytes;
    for (const s of this.bandC) total += s.bytes;
    return total;
  }

  // Internal wiring for Timeline.seek's deserialize call — not part of
  // §6.2's literal method list, but required so `config` has exactly one
  // owner (§6.2, §13.5) instead of being threaded through every call site.
  getConfig(): SimConfig {
    if (!this.config) throw new Error('SnapshotStore.getConfig: no snapshot captured yet');
    return this.config;
  }
}
