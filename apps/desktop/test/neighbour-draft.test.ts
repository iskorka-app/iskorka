import { describe, expect, it } from 'vitest';

import { neighbourDraftId } from '../src/shared/drafts.ts';

const open = ['a', 'b', 'c'].map((id) => ({ id, code: '' }));

describe('neighbourDraftId', () => {
  it('should go to the next and the previous tab in their order', () => {
    expect(neighbourDraftId({ open, activeId: 'b' }, 1)).toBe('c');
    expect(neighbourDraftId({ open, activeId: 'b' }, -1)).toBe('a');
  });

  it('should go around the ends', () => {
    expect(neighbourDraftId({ open, activeId: 'c' }, 1)).toBe('a');
    expect(neighbourDraftId({ open, activeId: 'a' }, -1)).toBe('c');
  });

  it('should stay on the only tab and go nowhere without an active one', () => {
    expect(neighbourDraftId({ open: open.slice(0, 1), activeId: 'a' }, 1)).toBe('a');
    expect(neighbourDraftId({ open, activeId: null }, 1)).toBeNull();
  });
});
