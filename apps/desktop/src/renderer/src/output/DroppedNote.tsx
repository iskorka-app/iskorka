import { ENTRY_SEPARATOR, droppedText } from './entries.ts';

export function DroppedNote({ count }: { count: number | undefined }) {
  if (!count) return null;
  return <span className="entry-dropped" data-testid="dropped-count">{`${ENTRY_SEPARATOR}${droppedText(count)}`}</span>;
}
