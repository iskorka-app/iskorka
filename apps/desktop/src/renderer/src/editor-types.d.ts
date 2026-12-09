// Ambient declarations of the build-time modules from build/editor-types.ts; a
// file without imports, so TypeScript reads them as declarations, not augmentations.
declare module 'virtual:editor-types/node' {
  /** `file:///node_modules/<package>/<file>` → declaration text. */
  const files: Record<string, string>;
  export default files;
}

declare module 'virtual:editor-types/react' {
  const files: Record<string, string>;
  export default files;
}
