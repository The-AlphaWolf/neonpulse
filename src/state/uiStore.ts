// §9.1 UiStore, frozen shape. Interaction-driven, instant (no throttle) —
// contrast simStore (Phase 5), which is controller-driven and throttled.
// Materialized here in Phase 4 (not Phase 5, where the manifest files this
// module) because TASKS.md Phase 4 task 7 requires node picking to write to
// it; the interface itself is unchanged from what §9.1 already froze, and
// Phase 5 adds the panels/link-picking wiring, not a reshape. See
// PHASE_4_REPORT.md.
import { create } from 'zustand';
import type { LinkId, NodeId } from '../sim/types';

export interface UiStore {
  selectedNode: NodeId | null;
  selectedLink: LinkId | null;
  hoveredNode: NodeId | null;
  cameraMode: 'orbit' | 'follow';
  panels: { inspector: boolean; timeline: boolean; incidents: boolean };
  // Actions. Node picking is Phase 4 (raycast). Link selection is Phase 5:
  // no link raycast picking exists (render/Links.tsx is Phase-4-owned, not
  // touched here), so links are chosen by id from the Inspector instead.
  selectNode(id: NodeId | null): void;
  selectLink(id: LinkId | null): void;
  hoverNode(id: NodeId | null): void;
}

export const useUiStore = create<UiStore>((set) => ({
  selectedNode: null,
  selectedLink: null,
  hoveredNode: null,
  cameraMode: 'orbit',
  panels: { inspector: true, timeline: true, incidents: true },
  selectNode: (id) => set({ selectedNode: id }),
  selectLink: (id) => set({ selectedLink: id }),
  hoverNode: (id) => set({ hoveredNode: id }),
}));
