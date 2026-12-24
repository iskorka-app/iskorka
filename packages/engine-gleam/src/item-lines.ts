// How a line of a Gleam script looks when it starts a top-level item, for code
// the script parser cannot read.

/** A line that may start a top-level item: not indented, and not going on with the line before. */
export const ITEM_START = /^[^\s})\]|.,]/;
/** What starts a definition rather than a script line. */
export const DEFINITION = /^(?:pub\b|import\b|type\b|const\b|@|fn\s+[a-z_])/;
