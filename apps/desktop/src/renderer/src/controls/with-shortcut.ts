/** A button's tooltip: what it does, and its shortcut when it has one. */
export const withShortcut = (label: string, shortcut: string): string => (shortcut ? `${label} (${shortcut})` : label);
