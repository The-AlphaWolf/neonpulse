// §9.1 SimStore. Controller-driven, throttled to 4 Hz (§11 item 4) via a
// polled sync — SimController exposes no push/subscribe hook, so the store
// pulls on a timer instead; net write frequency is the same 4 Hz the RFC
// specifies. `import type` only for SimController (§2.3, §9.2 rule 0):
// state/ never value-imports engine/, so it never constructs or calls into
// the controller except through the instance handed to init().
//
// Additive beyond §9.1's literal action list: fastWindowStart, nodeCount,
// linkCount, and the failNode/recoverNode/degradeLink/regionOutage/
// trafficBurst/inspect* members. The scrubber's three zones need
// fastWindowStart (TASKS.md Phase 5 task 4); chaos buttons and the
// Inspector need node/link/packet detail and multi-event injection that
// only the controller can reach (chaos/ and World are off-limits to state/
// and ui/ by the §2.3 table) and that inject()'s single next-tick stamp
// can't express for multi-tick batches like regionOutage. See
// PHASE_5_REPORT.md "Documented deviations".
import { create } from 'zustand';
import type { SimController } from '../engine/simController';
import type { Incident, LinkId, NodeId, PacketView, SimEvent, SimLink, SimNode, Tick, WorldStats } from '../sim/types';

const SYNC_HZ = 4;
const SYNC_MS = 1000 / SYNC_HZ;

export interface SimStore {
  status: 'running' | 'paused' | 'seeking';
  speed: 0.5 | 1 | 2 | 4;
  tick: Tick;
  maxTick: Tick;
  windowStart: Tick;
  fastWindowStart: Tick;
  stats: WorldStats;
  incidents: Incident[];
  nodeCount: number;
  linkCount: number;

  play(): void;
  pause(): void;
  setSpeed(s: 0.5 | 1 | 2 | 4): void;
  stepOnce(): void;
  seek(t: Tick): void;
  inject(e: SimEvent): void;
  loadScenario(name: string): void;

  failNode(id: NodeId): void;
  recoverNode(id: NodeId): void;
  degradeLink(id: LinkId, factor: number): void;
  regionOutage(center: NodeId, radius: number): void;
  trafficBurst(srcRegion: NodeId, multiplier: number, duration: Tick): void;

  inspectNode(id: NodeId): SimNode | undefined;
  inspectLink(id: LinkId): SimLink | undefined;
  inspectPacketsAtNode(id: NodeId): PacketView[];

  init(controller: SimController): void;
}

// Module-scope, not store state: the controller instance and its sync timer
// are plumbing, not UI-observable data (§9.1: "the World object is not in
// any store").
let controllerRef: SimController | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;

function assertInit(c: SimController | null): asserts c is SimController {
  if (!c) throw new Error('simStore: action called before init(controller)');
}

export const useSimStore = create<SimStore>((set, get) => {
  function sync(): void {
    const c = controllerRef;
    if (!c) return;
    set({
      status: c.getStatus(),
      tick: c.getTick(),
      maxTick: c.getMaxTick(),
      windowStart: c.getWindowStart(),
      fastWindowStart: c.getFastWindowStart(),
      // Fresh copies, not the controller's live references: IncidentDetector
      // mutates `incidents` in place (push, never reassign) and WorldStats
      // fields are mutated in place too, so handing out the same reference
      // every sync would make Zustand's per-selector equality check see "no
      // change" forever and a subscriber like IncidentFeed would never
      // re-render on a new incident.
      stats: { ...c.getStats() },
      incidents: [...c.getIncidents()],
    });
  }

  return {
    status: 'paused',
    speed: 1,
    tick: 0,
    maxTick: 0,
    windowStart: 0,
    fastWindowStart: 0,
    stats: { spawned: 0, delivered: 0, dropped: 0, inFlight: 0, queued: 0, avgLatencyTicks: 0 },
    incidents: [],
    nodeCount: 0,
    linkCount: 0,

    play() { assertInit(controllerRef); controllerRef.start(); sync(); },
    pause() { assertInit(controllerRef); controllerRef.pause(); sync(); },
    setSpeed(s) { assertInit(controllerRef); controllerRef.setSpeed(s); set({ speed: s }); },
    stepOnce() { assertInit(controllerRef); controllerRef.stepOnce(); sync(); },

    seek(t) {
      assertInit(controllerRef);
      if (get().status === 'running') controllerRef.pause();
      set({ status: 'seeking' });
      // Yield one tick so React can paint 'seeking' before the synchronous
      // replay blocks the main thread. Seeking stays synchronous main-thread
      // work until Phase 6 (TASKS.md Phase 5 Risks) — this buys a visible
      // state change instead of a silent freeze, not real progress.
      setTimeout(() => {
        if (!controllerRef) return;
        controllerRef.seek(t);
        sync();
      }, 0);
    },

    inject(e) { assertInit(controllerRef); controllerRef.inject(e); },
    loadScenario(name) { assertInit(controllerRef); controllerRef.loadScenario(name); },

    failNode(id) { assertInit(controllerRef); controllerRef.failNode(id); },
    recoverNode(id) { assertInit(controllerRef); controllerRef.recoverNode(id); },
    degradeLink(id, factor) { assertInit(controllerRef); controllerRef.degradeLink(id, factor); },
    regionOutage(center, radius) { assertInit(controllerRef); controllerRef.regionOutageAt(center, radius); },
    trafficBurst(srcRegion, multiplier, duration) { assertInit(controllerRef); controllerRef.trafficBurstAt(srcRegion, multiplier, duration); },

    inspectNode(id) { assertInit(controllerRef); return controllerRef.getNode(id); },
    inspectLink(id) { assertInit(controllerRef); return controllerRef.getLink(id); },
    inspectPacketsAtNode(id) { assertInit(controllerRef); return controllerRef.getPacketsAtNode(id); },

    init(controller) {
      controllerRef = controller;
      if (syncTimer) clearInterval(syncTimer);
      syncTimer = setInterval(sync, SYNC_MS);
      set({ nodeCount: controller.buffers.nodeCount, linkCount: controller.buffers.linkCount });
      sync();
    },
  };
});
