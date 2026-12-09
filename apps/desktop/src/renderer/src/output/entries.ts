import type { Entry } from '@iskorka/engine-protocol';

import { isHiddenEntry } from './format-value.ts';

/** Between entries of one line, in the pane and inline. */
export const ENTRY_SEPARATOR = '  ';

export interface SplitEntries {
  byLine: Map<number, Entry[]>;
  /** Output a library printed on its own, with no line in the tab code. */
  unattributed: Entry[];
}

export function splitEntries(entries: readonly Entry[], showUndefined: boolean): SplitEntries {
  const byLine = new Map<number, Entry[]>();
  const unattributed: Entry[] = [];
  for (const entry of entries) {
    if (isHiddenEntry(entry, showUndefined)) continue;
    if (entry.line === null) {
      unattributed.push(entry);
      continue;
    }
    const line = byLine.get(entry.line);
    if (line) line.push(entry);
    else byLine.set(entry.line, [entry]);
  }
  return { byLine, unattributed };
}

export function entryClassName(entry: Entry): string {
  return entry.level ? `entry entry-${entry.source} entry-level-${entry.level}` : `entry entry-${entry.source}`;
}

/** Entries the engine counted but did not send because of its per-line limit. */
export function droppedText(count: number): string {
  return `${count} not recorded`;
}
