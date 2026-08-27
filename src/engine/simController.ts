// §12.4: the ONLY owner of World, EventLog, SnapshotStore, Timeline and
// IncidentDetector. Public surface (manifest §3 `controller`) is identical
// in direct and worker mode (Phase 6) — callers never construct any of the
// above themselves.
import { IncidentDetector } from '../chaos/incidents';
import * as chaosEvents from '../chaos/chaosEvents';
import { scenarios } from '../chaos/scenarios';
import { EventLog } from '../timeMachine/eventLog';
import { SnapshotStore } from '../timeMachine/snapshots';
import { Timeline } from '../timeMachine/timeline';
import { createWorld, tick } from '../sim/world';
import { readPacket } from '../sim/packets';
import type { Incident, LinkId, NodeId, PacketView, SimConfig, SimEvent, SimLink, SimNode, Tick, World, WorldStats } from '../sim/types';
import { createRenderBuffers, fillBuffers } from './bridge';
import type { RenderBuffers } from './bridge';

// §11 item 4: fixed-tick accumulator with spiral-of-death guard — cap
// ticks-per-frame at this many, drop remainder.
const MAX_TICKS_PER_FRAME = 4;

export type SimStatus = 'running' | 'paused';

export class SimController {
  private world: World;
  private readonly log: EventLog;
  private readonly snapshots: SnapshotStore;
  private readonly timeline: Timeline;
  private readonly detector: IncidentDetector;
  private readonly tickMs: number;

  private status: SimStatus = 'paused';
  // §6.4: set when a seek lands in the past. The NEXT appended event is the
  // one that branches the timeline, so truncation is deferred to that append
  // rather than done in seek() — seeking alone is read-only exploration and
  // must stay able to scrub forward again.
  private branchPending = false;
  private speed = 1;
  private accMs = 0;
  private lastNowMs: number | null = null;
  private alpha = 0;

  // Dev-only instrumentation, read by the HUD (§11: "A dev-only HUD ... MUST
  // exist from Phase 4 onward"; §12.6 task 1 adds tick p95 + fillBuffers
  // time on top of the Phase-4 fields). Not in manifest §3's literal method
  // list — see PHASE_4_REPORT.md. Nothing here feeds simulation logic or sits
  // on the tick path; it is read-only telemetry the HUD polls per frame.
  private readonly tickCostSamples = new Float32Array(128);
  private tickCostSampleCount = 0;
  private tickCostSampleIdx = 0;
  readonly devStats = { lastTickCostMs: 0, fillBufferCallsLastFrame: 0, lastFillBuffersMs: 0, tickCostP95Ms: 0 };

  readonly buffers: RenderBuffers;

  constructor(config: SimConfig) {
    // Fixed order (manifest §4 initialization_order / §12.4):
    // createWorld -> EventLog -> SnapshotStore(budget) -> Timeline(log, snapshots)
    // -> IncidentDetector -> capture pinned tick-0 -> fill BOTH render buffers.
    // Plain field assignments, not initializers, so the sequence below is the
    // real execution order rather than TS's field-initializer hoisting.
    this.world = createWorld(config);
    this.log = new EventLog();
    this.snapshots = new SnapshotStore(config.snapshotBudgetBytes);
    this.timeline = new Timeline(this.log, this.snapshots);
    this.detector = new IncidentDetector();
    this.snapshots.capture(this.world); // pinned tick-0
    this.buffers = createRenderBuffers(this.world);
    fillBuffers(this.world, this.buffers);
    fillBuffers(this.world, this.buffers); // both prev and curr hold tick 0

    this.tickMs = 1000 / config.tickRate;
  }

  start(): void {
    this.status = 'running';
    this.lastNowMs = null; // re-anchor so the paused gap isn't read as elapsed sim time
  }

  pause(): void {
    this.status = 'paused';
  }

  setSpeed(x: number): void {
    this.speed = x;
  }

  stepOnce(): void {
    this.runOneTick();
    fillBuffers(this.world, this.buffers);
    fillBuffers(this.world, this.buffers); // single manual step: both buffers hold it, no stale lerp
    this.alpha = 0;
  }

  // Stamps e.tick = world.tick + 1, appends to the log. Does NOT call
  // applyEvent — the event takes effect at step 0 of the next tick, on the
  // identical code path replay uses (§4.5, §12.4).
  inject(e: SimEvent): void {
    this.appendAt([{ ...e, tick: this.world.tick + 1 }]);
  }

  // detector.reset() -> timeline.seek(t, detector.onTick) -> replace World
  // wholesale (§12.4). Both buffers are refilled and alpha reset to 0 so a
  // scrub never lerps across the whole graph (§8.1).
  seek(t: Tick): void {
    this.branchPending = t < this.timeline.maxTick();
    this.detector.reset();
    this.world = this.timeline.seek(t, (w) => this.detector.onTick(w));
    fillBuffers(this.world, this.buffers);
    fillBuffers(this.world, this.buffers);
    this.accMs = 0;
    this.alpha = 0;
  }

  // rAF accumulator (§8.2, §11 item 4). Returns the interpolation alpha for
  // the packet shader's mix(aPrev, aCurr, uAlpha). fillBuffers runs at most
  // twice per call — only for the final two ticks of the batch (§8.1).
  frame(nowMs: number): number {
    this.devStats.fillBufferCallsLastFrame = 0;
    if (this.lastNowMs === null) {
      this.lastNowMs = nowMs;
      return this.alpha;
    }
    const dtMs = nowMs - this.lastNowMs;
    this.lastNowMs = nowMs;
    if (this.status !== 'running') return this.alpha;

    this.accMs += dtMs * this.speed;

    let n = 0;
    while (this.accMs >= this.tickMs && n < MAX_TICKS_PER_FRAME) {
      n++;
      this.accMs -= this.tickMs;
    }
    if (this.accMs >= this.tickMs) this.accMs = 0; // spiral-of-death guard: drop the remainder

    let fillBuffersMsThisFrame = 0;
    for (let i = 0; i < n; i++) {
      const tickStart = performance.now();
      this.runOneTick();
      const tickCostMs = performance.now() - tickStart;
      this.tickCostSamples[this.tickCostSampleIdx] = tickCostMs;
      this.tickCostSampleIdx = (this.tickCostSampleIdx + 1) % this.tickCostSamples.length;
      if (this.tickCostSampleCount < this.tickCostSamples.length) this.tickCostSampleCount++;
      this.devStats.lastTickCostMs = tickCostMs;

      if (n - i <= 2) {
        const fbStart = performance.now();
        fillBuffers(this.world, this.buffers);
        fillBuffersMsThisFrame += performance.now() - fbStart;
        this.devStats.fillBufferCallsLastFrame++;
      }
    }
    if (this.devStats.fillBufferCallsLastFrame > 0) this.devStats.lastFillBuffersMs = fillBuffersMsThisFrame;
    if (this.tickCostSampleCount > 0) this.devStats.tickCostP95Ms = this.percentile95();

    this.alpha = this.tickMs > 0 ? this.accMs / this.tickMs : 0;
    return this.alpha;
  }

  // Dev instrumentation only (§12.6 task 1). Sorts a bounded 128-sample copy
  // — trivial cost, not on the tick path, called at most once per rAF frame.
  private percentile95(): number {
    const n = this.tickCostSampleCount;
    const sorted = Array.from(this.tickCostSamples.slice(0, n)).sort((a, b) => a - b);
    return sorted[Math.min(n - 1, Math.floor(n * 0.95))];
  }

  private runOneTick(): void {
    const events = this.log.eventsAt(this.world.tick + 1);
    tick(this.world, events as SimEvent[]);
    this.timeline.onTick(this.world);
    this.detector.onTick(this.world);
  }

  // ── Phase 5 additions ────────────────────────────────────────────────
  // §9.1/§9.2: simStore is "updated by SimController" and reaches chaos
  // actions through it — but the manifest §3 method list (frozen before §9.1
  // landed) has none of this, and the §2.3 import table gives state/ and
  // ui/ no path to World or chaos/ at all, only to this controller instance.
  // These are pure reads plus thin event-construction wrappers; no existing
  // method's behavior changes. Documented deviation — see PHASE_5_REPORT.md.

  getStatus(): SimStatus { return this.status; }
  getTick(): Tick { return this.world.tick; }
  getMaxTick(): Tick { return this.timeline.maxTick(); }
  getWindowStart(): Tick { return this.snapshots.windowStart(); }
  getFastWindowStart(): Tick { return this.snapshots.fastWindowStart(); }
  getStats(): WorldStats { return this.world.stats; }
  getIncidents(): Incident[] { return this.detector.incidents; }
  getNode(id: NodeId): SimNode | undefined { return this.world.nodes[id]; }
  getLink(id: LinkId): SimLink | undefined { return this.world.links[id]; }

  // Materialized on demand only, never on the tick path (§4.9 PacketView doc).
  getPacketsAtNode(id: NodeId): PacketView[] {
    const node = this.world.nodes[id];
    if (!node) return [];
    const out: PacketView[] = [];
    for (let i = 0; i < node.queueCount; i++) {
      const idx = (node.queueHead + i) % node.queueCapacity;
      out.push(readPacket(this.world.packets, node.queue[idx]));
    }
    return out;
  }

  failNode(id: NodeId): void { this.appendAt(chaosEvents.nodeFail(this.world.tick + 1, id)); }
  recoverNode(id: NodeId): void { this.appendAt(chaosEvents.nodeRecover(this.world.tick + 1, id)); }
  degradeLink(id: LinkId, factor: number): void { this.appendAt(chaosEvents.linkDegrade(this.world.tick + 1, id, factor)); }
  regionOutageAt(center: NodeId, radius: number): void {
    this.appendAt(chaosEvents.regionOutage(this.world, this.world.tick + 1, center, radius));
  }
  trafficBurstAt(srcRegion: NodeId, multiplier: number, duration: Tick): void {
    this.appendAt(chaosEvents.trafficBurst(this.world.tick + 1, srcRegion, multiplier, duration));
  }

  // Scenario events are tick-1-relative (§7.2); offset onto the live tick so
  // a scenario loaded mid-run schedules starting next tick, not at tick 1.
  loadScenario(name: string): void {
    const scenario = scenarios.find((s) => s.name === name);
    if (!scenario) throw new Error(`SimController.loadScenario: unknown scenario "${name}"`);
    const base = this.world.tick;
    const events = scenario.generate(this.world.config, base);
    this.appendAt(events.map((e) => ({ ...e, tick: base + e.tick })));
  }

  // Unlike inject(), preserves each event's own (already-absolute) tick —
  // inject()'s single next-tick stamp would collapse a multi-tick batch
  // (e.g. regionOutage's fail-now/recover-later pair) onto one tick.
  private appendAt(events: SimEvent[]): void {
    // §6.4: the first input after a backward seek branches the timeline —
    // drop the abandoned future's events AND snapshots before appending, or a
    // later seek restores a world the current timeline never produced.
    if (this.branchPending) {
      this.branchPending = false;
      this.timeline.truncateAfter(this.world.tick);
    }
    for (const e of events) this.log.append(e);
  }
}
