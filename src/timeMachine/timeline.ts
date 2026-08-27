// §6.2/§6.3: seek/replay controller, owning the event log and snapshot store
// together. `observer` is an opaque per-tick callback supplied by engine/ so
// the incident detector (chaos/) can rebuild over a replayed range without
// timeMachine/ ever importing chaos/ (§2.3, §7.4).
import { hash } from '../sim/hash';
import { isRoutingStageActive, recomputeRouting } from '../sim/routing';
import { deserialize } from '../sim/serialize';
import { tick } from '../sim/world';
import type { SimEvent, Tick, World } from '../sim/types';
import type { EventLog } from './eventLog';
import type { SnapshotStore } from './snapshots';

export type ReplayObserver = (world: World) => void;

export class Timeline {
  // Tracks the furthest tick the live loop has reached — the scrubber's
  // extent (§6.2's maxTick doc: "extent for the scrubber"). Updated only by
  // onTick, which the controller calls after each LIVE tick — never during a
  // seek's internal replay, so read-only history exploration never changes
  // what the scrubber reports as "the present."
  private latestTick: Tick = 0;

  // §12.6: true when a K-boundary was reached while a staged routing
  // recompute was in progress — capture is held until the stage finishes.
  // This is what guarantees every ACTUAL snapshot moment has no active
  // stage, so a restored World's one-time full recompute (world.ts) always
  // reproduces exactly what the live run had at that tick, and replay from
  // there reruns the identical deterministic staging schedule going forward
  // — no need to snapshot stage progress at all.
  private captureDeferred = false;

  constructor(
    private readonly log: EventLog,
    private readonly snapshots: SnapshotStore,
  ) {}

  // §6.3 seek algorithm, verbatim. Returns a NEW World; the caller (engine/)
  // replaces its reference wholesale — nothing here mutates in place.
  seek(target: Tick, observer?: ReplayObserver): World {
    const snap = this.snapshots.nearestAtOrBefore(target);
    if (!snap) {
      throw new Error('Timeline.seek: no snapshot retained — capture the pinned tick-0 snapshot before seeking');
    }

    const world = deserialize(snap.state, this.snapshots.getConfig());
    const restoredHash = hash(world);
    if (restoredHash !== snap.hash) {
      throw new Error(
        `Timeline.seek: restored hash ${restoredHash} does not match the snapshot's recorded hash ${snap.hash} at tick ${snap.tick}`,
      );
    }

    // §13 invariant 2 (replay equivalence) vs §12.6 staged routing. A restored
    // World arrives with routingDirty=true / routingEverComputed=false, so its
    // FIRST replayed tick would take world.ts's full-synchronous rebuild branch
    // while the live run at that same tick took the STAGED branch — the live
    // table stays stale for ceil(N / STAGED_DESTS_PER_TICK) ticks, the replayed
    // one updates instantly. A topology event landing exactly on that first
    // replayed tick therefore forwarded packets against two different tables
    // and diverged the hash (reproduced at target scale: event at snapshot+1,
    // 500 nodes, first divergence one tick later; no divergence once the event
    // sits further into the replay, nor below N = STAGED_DESTS_PER_TICK where
    // a stage completes within a single tick).
    //
    // Converging the table HERE — before the first replayed tick — puts the
    // restored World in exactly the state a live World occupies at a snapshot
    // moment: routing complete, nothing staged (capture is deferred while a
    // stage is active, see onTick, so a snapshot tick never has one running).
    // Every replayed tick then runs the identical live code path. Clearing
    // routingDirty is load-bearing: left set, the first replayed tick would
    // instead open a stage the live run never had.
    recomputeRouting(world);
    world.routingDirty = false;
    world.routingEverComputed = true;

    while (world.tick < target) {
      const events = this.log.eventsAt(world.tick + 1);
      // tick() contractually never mutates `events` (§5.2) — EventLog hands
      // back its shared frozen empty array when nothing is scheduled, so the
      // readonly type is a real guarantee, just narrower than tick()'s
      // Phase-1 signature (written before a readonly source existed).
      tick(world, events as SimEvent[]);
      observer?.(world);
    }

    // A seek changes what "current" means for append validation — whether
    // rewinding (branch about to happen) or replaying forward to catch up —
    // so the log's cursor must track the new position explicitly.
    this.log.advance(world.tick);

    return world;
  }

  maxTick(): Tick {
    return this.latestTick;
  }

  // §6.4 branching: seeking backward then injecting discards the abandoned
  // future. Both stores must go, not just the log — a stale snapshot from the
  // discarded timeline would still win nearestAtOrBefore() and restore a world
  // this timeline never produced. The extent comes back to the branch point
  // too, so the scrubber stops advertising ticks that no longer exist.
  truncateAfter(tick: Tick): void {
    this.log.truncateAfter(tick);
    this.snapshots.truncateAfter(tick);
    this.latestTick = tick;
    this.captureDeferred = false;
  }

  // Called by the controller after each live tick (§6.2). Captures a
  // snapshot on the K boundary; K comes from world.config.snapshotInterval,
  // not a parameter here, since config is immutable per world (§4.2, §13.6).
  onTick(world: World): void {
    this.latestTick = world.tick;
    this.log.advance(world.tick);
    if (world.tick % world.config.snapshotInterval === 0 || this.captureDeferred) {
      if (isRoutingStageActive(world)) {
        this.captureDeferred = true;
      } else {
        this.snapshots.capture(world);
        this.captureDeferred = false;
      }
    }
  }
}
