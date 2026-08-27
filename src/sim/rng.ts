import type { World } from './types';

// mulberry32. Small, fast, good enough for simulation (not crypto). The ONLY
// randomness in sim/ — world.rngState is part of World precisely so replay
// can reproduce every draw (§4.9).
//
// Uses only integer bitwise ops and Math.imul (exact 32-bit multiply, added
// to the language specifically for cross-engine determinism) — none of the
// transcendentals §4.9 restricts. T10 checks for Math.sin/cos/pow/exp/log/atan2,
// not this.
export function rngNext(world: World): number {
  const a = (world.rngState + 0x6d2b79f5) | 0;
  world.rngState = a;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
