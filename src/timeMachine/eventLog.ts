// §6.2: append-only log of external SimEvents, the only inputs to the sim.
// timeMachine/ may import sim/ (§2.3) — never chaos/.
import type { SimEvent, Tick } from '../sim/types';

// Shared frozen instance so a tick with nothing scheduled allocates nothing
// (§5.2, §6.2) — every caller gets the same reference back.
const EMPTY: readonly SimEvent[] = Object.freeze([]);

export class EventLog {
  private readonly byTick = new Map<Tick, SimEvent[]>();

  // The log's own notion of "world.tick", used to reject a past-tick append
  // without holding a World reference. Kept in sync explicitly via advance()
  // — deliberately NOT a side effect of eventsAt(), which must stay a pure
  // lookup so code can peek at a tick's schedule (an Inspector tooltip, a
  // test assertion) without perturbing append validation.
  private currentTick: Tick = 0;

  // e.tick MUST be > world.tick — appending at or before the current tick is
  // a programming error: that tick is already computed and cannot be
  // re-derived, so accepting it would desynchronize live state from the log.
  append(e: SimEvent): void {
    if (e.tick <= this.currentTick) {
      throw new Error(`EventLog.append: tick ${e.tick} is not after the current tick ${this.currentTick}`);
    }
    const list = this.byTick.get(e.tick);
    if (list) list.push(e);
    else this.byTick.set(e.tick, [e]);
  }

  eventsAt(tick: Tick): readonly SimEvent[] {
    return this.byTick.get(tick) ?? EMPTY;
  }

  // Advances (or, after a rewind, resets) the log's notion of "the current
  // tick". Called by Timeline after every live tick and after every seek
  // (§6.2, §6.3) — never inferred from eventsAt, which stays side-effect-free.
  advance(tick: Tick): void {
    this.currentTick = tick;
  }

  eventsInRange(from: Tick, to: Tick): SimEvent[] {
    const out: SimEvent[] = [];
    for (let t = from; t <= to; t++) {
      const list = this.byTick.get(t);
      if (list) out.push(...list);
    }
    return out;
  }

  // Branch: seek back + new input discards the future (§6.4).
  truncateAfter(tick: Tick): void {
    for (const t of [...this.byTick.keys()]) {
      if (t > tick) this.byTick.delete(t);
    }
    if (this.currentTick > tick) this.currentTick = tick;
  }
}
