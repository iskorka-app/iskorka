import type { monaco } from './monaco.ts';

// Type hovers open after Monaco's usual 300 ms: a longer wait made every
// lookup feel sluggish. Below the word, as Monaco puts them in this version,
// they kept landing under a pointer that read downward; above the line they
// stay out of its way. Leaving a hover, Monaco waits its hiding delay before
// it reacts to the next word (300 ms by default); 100 ms is still enough to
// reach the hover just above, and the next hover comes sooner. The system
// cursor flicker on macOS 26 is a separate Electron bug (#54817), worked
// around by the arrow-only cursor (main/arrow-cursor.ts).
const HOVER_DELAY_MS = 300;
const HOVER_HIDING_DELAY_MS = 100;

export const HOVER_OPTIONS: monaco.editor.IEditorHoverOptions = { delay: HOVER_DELAY_MS, hidingDelay: HOVER_HIDING_DELAY_MS, above: true };
