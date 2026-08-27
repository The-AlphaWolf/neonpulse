// §7.1/§7.2: read-only observer over World transitions. Called by the
// controller after each live tick AND passed to Timeline.seek as the replay
// observer (§6.2) — the only way chaos/ participates in replay without
// timeMachine/ importing chaos/ (§7.4). Three blunt rules only (§12.3 Risks):
// outage, sustained per-direction utilization > 0.9, drop-rate spike.
// Correlated failures within a time window merge into one `cascade`.
import { hashTriple } from '../sim/hash';
import type { Incident, Tick, World } from '../sim/types';

const CONGESTION_UTIL_THRESHOLD = 0.9; // detector's own threshold — independent
const CONGESTION_SUSTAIN_TICKS = 10; // of the sim's cascade rule (§7.3), a separate concern
const DROP_SPIKE_MIN_DROPS = 5; // dropped-this-tick delta that counts as a spike
const CORRELATION_WINDOW: Tick = 50; // failures starting within this many ticks of
// each other are correlated into a single `cascade` incident

const KIND_ORDINAL = {
  'node-outage': 0,
  'link-outage': 1,
  'congestion-collapse': 2,
  cascade: 3,
  'packet-storm': 4,
} as const;

// A subject's "currently open incident" pointer. Indirection (rather than
// storing the Incident directly) is what lets startCascade() redirect an
// ALREADY-STORED tracker to the shared cascade Incident it just got absorbed
// into, so that subject's eventual close() correctly closes the cascade
// (or decrements its open-member count) instead of a now-unpublished orphan.
interface Handle {
  incident: Incident;
}

export class IncidentDetector {
  readonly incidents: Incident[] = [];

  private nodeHandle: (Handle | null)[] = [];
  private linkOutageHandle: (Handle | null)[] = [];
  private linkCongestionHandle: (Handle | null)[] = [];
  private linkCongestionTicks: number[] = [];
  private stormHandle: Handle | null = null;
  private sized = false;

  private openPrimitives: Handle[] = []; // standalone (not-yet-cascaded) open incidents
  private activeCascade: Incident | null = null;
  private cascadeLastActivityTick: Tick = -Infinity;
  private readonly cascadeOpenMembers = new Map<number, number>();
  private previousDropped = 0;

  // MUST be called before a seek's replay range (§7.2) — rebuilds identical
  // state (including id values) as a live run over the same tick sequence.
  reset(): void {
    this.incidents.length = 0;
    this.nodeHandle = [];
    this.linkOutageHandle = [];
    this.linkCongestionHandle = [];
    this.linkCongestionTicks = [];
    this.stormHandle = null;
    this.sized = false;
    this.openPrimitives = [];
    this.activeCascade = null;
    this.cascadeLastActivityTick = -Infinity;
    this.cascadeOpenMembers.clear();
    this.previousDropped = 0;
  }

  onTick(world: World): void {
    if (!this.sized) {
      this.nodeHandle = new Array(world.nodes.length).fill(null);
      this.linkOutageHandle = new Array(world.links.length).fill(null);
      this.linkCongestionHandle = new Array(world.links.length).fill(null);
      this.linkCongestionTicks = new Array(world.links.length).fill(0);
      this.sized = true;
    }

    const tick = world.tick;

    // Rule 1a: node outage.
    for (let i = 0; i < world.nodes.length; i++) {
      const down = world.nodes[i].status === 'down';
      const open = this.nodeHandle[i];
      if (down && !open) {
        this.nodeHandle[i] = this.open('node-outage', { nodes: [i], links: [] }, i, tick, 2, `Node ${i} down`);
      } else if (!down && open) {
        this.close(open, tick);
        this.nodeHandle[i] = null;
      }
    }

    // Rule 1b: link outage (down or degraded — either leaves 'up').
    for (let i = 0; i < world.links.length; i++) {
      const link = world.links[i];
      const bad = link.status !== 'up';
      const open = this.linkOutageHandle[i];
      if (bad && !open) {
        this.linkOutageHandle[i] = this.open('link-outage', { nodes: [], links: [i] }, i, tick, 2, `Link ${i} ${link.status}`);
      } else if (!bad && open) {
        this.close(open, tick);
        this.linkOutageHandle[i] = null;
      }
    }

    // Rule 2: sustained per-direction utilization above threshold.
    for (let i = 0; i < world.links.length; i++) {
      const link = world.links[i];
      const over = link.utilAB > CONGESTION_UTIL_THRESHOLD || link.utilBA > CONGESTION_UTIL_THRESHOLD;
      this.linkCongestionTicks[i] = over ? this.linkCongestionTicks[i] + 1 : 0;
      const open = this.linkCongestionHandle[i];
      if (this.linkCongestionTicks[i] >= CONGESTION_SUSTAIN_TICKS && !open) {
        this.linkCongestionHandle[i] = this.open('congestion-collapse', { nodes: [], links: [i] }, i, tick, 2, `Link ${i} congested`);
      } else if (this.linkCongestionTicks[i] === 0 && open) {
        this.close(open, tick);
        this.linkCongestionHandle[i] = null;
      }
    }

    // Rule 3: drop-rate spike, network-wide (no single subject).
    const delta = world.stats.dropped - this.previousDropped;
    this.previousDropped = world.stats.dropped;
    if (delta >= DROP_SPIKE_MIN_DROPS && !this.stormHandle) {
      this.stormHandle = this.open('packet-storm', { nodes: [], links: [] }, -1, tick, 1, `Packet storm: ${delta} drops this tick`);
    } else if (delta < DROP_SPIKE_MIN_DROPS && this.stormHandle) {
      this.close(this.stormHandle, tick);
      this.stormHandle = null;
    }
  }

  // Opens a new primitive incident, folding it into a still-active cascade or
  // starting a new one if another primitive opened within CORRELATION_WINDOW
  // ticks (§7.1: "groups correlated failures ... into a single cascade").
  private open(
    kind: Exclude<Incident['kind'], 'cascade'>,
    subjects: Incident['subjects'],
    primarySubjectId: number,
    tick: Tick,
    severity: Incident['severity'],
    summary: string,
  ): Handle {
    const primary: Incident = {
      id: hashTriple(tick, KIND_ORDINAL[kind], primarySubjectId),
      kind,
      severity,
      startTick: tick,
      endTick: -1,
      subjects,
      summary,
    };
    const handle: Handle = { incident: primary };

    if (this.activeCascade && tick - this.cascadeLastActivityTick <= CORRELATION_WINDOW) {
      this.foldIntoCascade(this.activeCascade, primary, tick);
      handle.incident = this.activeCascade;
      return handle;
    }

    for (const other of this.openPrimitives) {
      if (tick - other.incident.startTick <= CORRELATION_WINDOW) {
        handle.incident = this.startCascade(other, primary, tick);
        return handle;
      }
    }

    this.incidents.push(primary);
    this.openPrimitives.push(handle);
    return handle;
  }

  private startCascade(otherHandle: Handle, primary: Incident, tick: Tick): Incident {
    const other = otherHandle.incident;
    const idx = this.incidents.indexOf(other);
    if (idx !== -1) this.incidents.splice(idx, 1);
    this.removeFromOpenPrimitives(otherHandle);

    const primaryId = other.subjects.nodes[0] ?? other.subjects.links[0] ?? -1;
    const cascade: Incident = {
      id: hashTriple(other.startTick, KIND_ORDINAL.cascade, primaryId),
      kind: 'cascade',
      severity: 3,
      startTick: other.startTick,
      endTick: -1,
      subjects: {
        nodes: [...other.subjects.nodes, ...primary.subjects.nodes],
        links: [...other.subjects.links, ...primary.subjects.links],
      },
      summary: `Cascade: ${other.kind} + ${primary.kind}`,
    };
    this.incidents.push(cascade);
    this.activeCascade = cascade;
    this.cascadeLastActivityTick = tick;
    this.cascadeOpenMembers.set(cascade.id, 2);
    // Redirect the already-stored tracker so its subject's eventual close()
    // reaches the cascade instead of the now-unpublished standalone `other`.
    otherHandle.incident = cascade;
    return cascade;
  }

  private foldIntoCascade(cascade: Incident, primary: Incident, tick: Tick): void {
    cascade.subjects.nodes.push(...primary.subjects.nodes);
    cascade.subjects.links.push(...primary.subjects.links);
    this.cascadeLastActivityTick = tick;
    this.cascadeOpenMembers.set(cascade.id, (this.cascadeOpenMembers.get(cascade.id) ?? 0) + 1);
  }

  private close(handle: Handle, tick: Tick): void {
    const incident = handle.incident;
    if (incident.kind === 'cascade') {
      const remaining = (this.cascadeOpenMembers.get(incident.id) ?? 1) - 1;
      this.cascadeOpenMembers.set(incident.id, remaining);
      if (remaining <= 0) {
        incident.endTick = tick;
        if (this.activeCascade === incident) this.activeCascade = null;
      }
      return;
    }
    incident.endTick = tick;
    this.removeFromOpenPrimitives(handle);
  }

  private removeFromOpenPrimitives(handle: Handle): void {
    const idx = this.openPrimitives.indexOf(handle);
    if (idx !== -1) this.openPrimitives.splice(idx, 1);
  }
}
