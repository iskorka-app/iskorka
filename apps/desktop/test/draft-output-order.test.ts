import { describe, expect, it, vi } from 'vitest';

import { parseDraftsState } from '../src/main/drafts-store.ts';
import { outputOrderOf, withOutputOrderToggled } from '../src/shared/drafts.ts';

const tab = { id: 'a', code: '1' };

describe('the output order of a tab', () => {
  it('should follow the setting until the tab has an order of its own', () => {
    expect(outputOrderOf(tab, 'by-line')).toBe('by-line');
    expect(outputOrderOf(tab, 'chronological')).toBe('chronological');
    expect(outputOrderOf({ ...tab, outputOrder: 'chronological' }, 'by-line')).toBe('chronological');
  });

  it('should keep an order that differs from the setting with the tab', () => {
    expect(withOutputOrderToggled(tab, 'by-line')).toEqual({ ...tab, outputOrder: 'chronological' });
    expect(withOutputOrderToggled(tab, 'chronological')).toEqual({ ...tab, outputOrder: 'by-line' });
  });

  it('should follow the setting again once toggled back to it', () => {
    expect(withOutputOrderToggled({ ...tab, outputOrder: 'chronological' }, 'by-line')).toEqual(tab);
  });

  it('should toggle what is shown when the setting has come to match the own order', () => {
    // The tab is chronological, and by now so is the setting: a click must still change what the user sees.
    expect(withOutputOrderToggled({ ...tab, outputOrder: 'chronological' }, 'chronological')).toEqual({ ...tab, outputOrder: 'by-line' });
  });
});

describe('the stored output order', () => {
  it('should be read back with the tab', () => {
    const state = { open: [{ ...tab, outputOrder: 'chronological' }], activeId: 'a', closed: [{ id: 'b', code: '', outputOrder: 'by-line' }] };
    expect(parseDraftsState(state)).toEqual(state);
  });

  it('should be dropped when unknown, and the tab kept', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(parseDraftsState({ open: [{ ...tab, outputOrder: 'sideways' }], activeId: 'a', closed: [] }).open).toEqual([tab]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
