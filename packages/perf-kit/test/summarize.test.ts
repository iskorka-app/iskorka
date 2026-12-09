import { describe, expect, it } from 'vitest';

import { ABSOLUTE_FLOOR, summarize } from '../src/index.ts';

describe('summarize', () => {
  it('should report the median, p95 and max of the samples', () => {
    const result = summarize({ name: 'x', unit: 'ms', samples: [5, 1, 3, 2, 4] }, undefined);
    expect(result).toMatchObject({ median: 3, p95: 5, max: 5, regression: false, overBudget: false });
  });

  it('should flag a regression only when it is worse both relatively and absolutely', () => {
    expect(summarize({ name: 'small', unit: 'ms', samples: [4] }, 2).regression).toBe(false);
    expect(summarize({ name: 'big', unit: 'ms', samples: [200] }, 100).regression).toBe(true);
    expect(summarize({ name: 'within', unit: 'ms', samples: [110] }, 100).regression).toBe(false);
    expect(summarize({ name: 'memory', unit: 'MiB', samples: [100 + ABSOLUTE_FLOOR.MiB - 1] }, 70).regression).toBe(true);
  });

  it('should flag a median over budget', () => {
    expect(summarize({ name: 'x', unit: 'ms', samples: [120, 130, 140] }, undefined).overBudget).toBe(false);
    expect(summarize({ name: 'x', unit: 'ms', samples: [120, 130, 140], budget: 100 }, undefined).overBudget).toBe(true);
  });
});
