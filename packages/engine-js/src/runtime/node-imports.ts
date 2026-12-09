// Browser + Node: the page's own module loader is Chromium's
// and knows nothing of Node, so a run's imports of Node modules and packages
// go through `require` instead. Each one becomes a small module that re-exports
// what `require` returned, and the import map points the specifier at it.

/** A module the run imports: a Node built-in by its specifier, a package by the file Node resolved for it. */
export interface NodeModuleImport {
  specifier: string;
  /** Absent for a built-in. */
  path?: string;
}

/** Where the re-exporting modules find what `require` returned. */
const LOADED_GLOBAL = '__iskorkaNodeModules';
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

declare global {
  var __iskorkaNodeModules: Record<string, unknown> | undefined;
}

/** `import x from` gets module.exports, as Node gives a CommonJS module; an ES module required gets its own default. */
function defaultOf(loaded: unknown): string {
  return Object.prototype.toString.call(loaded) === '[object Module]' ? 'm.default' : 'm';
}

/**
 * Loads the run's Node modules with `load` (the page's `require`) and returns
 * an import map to modules that re-export them under their names.
 */
export function nodeImportMap(modules: readonly NodeModuleImport[], load: (id: string) => unknown, moduleUrl: (code: string) => string): Record<string, string> {
  const loaded: Record<string, unknown> = {};
  globalThis.__iskorkaNodeModules = loaded;
  return Object.fromEntries(
    modules.map(({ specifier, path }) => {
      const value = load(path ?? specifier);
      loaded[specifier] = value;
      const names = typeof value === 'object' || typeof value === 'function' ? Object.keys(value ?? {}).filter((name) => IDENTIFIER.test(name) && name !== 'default') : [];
      const code = [
        `const m = globalThis.${LOADED_GLOBAL}[${JSON.stringify(specifier)}];`,
        `export default ${defaultOf(value)};`,
        ...(names.length > 0 ? [`export const { ${names.join(', ')} } = m;`] : []),
      ].join('\n');
      return [specifier, moduleUrl(code)];
    }),
  );
}
