// Typings that ship with the app (build/editor-types.ts): Node's API, and
// React's with csstype. A package's typings can pull the same packages in as
// dependencies (any React library brings @types/react); added under the same
// paths they would replace the bundled ones, and removing that package would
// take them away. The bundled ones win.

const BUNDLED_PACKAGES = ['@types/node', '@types/react', '@types/react-dom', 'csstype'];
const BUNDLED_PREFIXES = BUNDLED_PACKAGES.map((name) => `file:///node_modules/${name}/`);

/** The declaration files of a package's typings the editor should add: all but the bundled ones. */
export function withoutBundledTypings(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([file]) => !BUNDLED_PREFIXES.some((prefix) => file.startsWith(prefix))));
}
