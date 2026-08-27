// §12.5 required test: "an action called before init throws" — never a
// silent no-op (§9.2 rule 0). One test, no component tests (§10).
import { describe, expect, it } from 'vitest';
import { useSimStore } from './simStore';

describe('simStore pre-init guard', () => {
  it('throws when an action is called before init(controller)', () => {
    expect(() => useSimStore.getState().play()).toThrow(/before init/);
    expect(() => useSimStore.getState().seek(10)).toThrow(/before init/);
    expect(() => useSimStore.getState().failNode(0)).toThrow(/before init/);
  });
});
