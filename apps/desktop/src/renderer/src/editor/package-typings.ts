import type { PackageTypes } from '../../../shared/packages.ts';
import { withoutBundledTypings } from './bundled-typings.ts';
import { addTypings, monaco } from './monaco.ts';
import { scanPackageImports } from './package-imports.ts';

// Typings of npm packages in the editor. Each draft's imports
// are scanned once typing pauses; for every package named, main reads its
// declaration files from the package store or a node_modules above the
// draft's working folder, and they go to the TypeScript worker. A package
// that is nowhere gets a marker on its import. TypeScript's own "Cannot find
// module" stays off: it cannot see the working folder, so it would flag every
// relative import too.

const MARKER_OWNER = 'iskorka-packages';
const SCAN_DELAY_MS = 500;

/** Answers of main, by draft folder and package, until the installed packages change. */
const answers = new Map<string, Promise<PackageTypes>>();
/** Typings given to the TypeScript worker, by package, with a fingerprint to skip unchanged ones. */
const loaded = new Map<string, { fingerprint: string; libraries: monaco.IDisposable[] }>();
const refreshers = new Set<() => void>();

window.iskorka.onPackagesChange(() => {
  answers.clear();
  for (const refresh of refreshers) refresh();
});

function typesOf(draftId: string, workingDirectory: string | null, packageName: string): Promise<PackageTypes> {
  // A draft without a chosen folder runs in its own one, which only main knows.
  const key = `${workingDirectory ?? `draft:${draftId}`}\0${packageName}`;
  let answer = answers.get(key);
  if (!answer) {
    answer = window.iskorka.packageTypes(draftId, workingDirectory, packageName);
    answers.set(key, answer);
  }
  return answer;
}

function provide(packageName: string, types: PackageTypes): void {
  const current = loaded.get(packageName);
  if (types.status !== 'typed') {
    for (const library of current?.libraries ?? []) library.dispose();
    loaded.delete(packageName);
    return;
  }
  const files = withoutBundledTypings(types.files);
  const fingerprint = Object.entries(files)
    .map(([file, text]) => `${file}:${text.length}`)
    .sort()
    .join('|');
  if (current?.fingerprint === fingerprint) return;
  for (const library of current?.libraries ?? []) library.dispose();
  const libraries = addTypings(files);
  loaded.set(packageName, { fingerprint, libraries });
}

export interface PackageTypingsTracker extends monaco.IDisposable {
  /** Scan again now, e.g. after the draft's working folder changed. */
  refresh: () => void;
}

/** Keeps the typings and the missing-package markers of one draft's model up to date. */
export function trackPackageTypings(model: monaco.editor.ITextModel, draftId: string, workingDirectory: () => string | null): PackageTypingsTracker {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  const update = async (): Promise<void> => {
    const current = ++generation;
    const mentions = scanPackageImports(model.getValue());
    const names = [...new Set(mentions.map((mention) => mention.packageName))];
    const folder = workingDirectory();
    const answered = await Promise.all(names.map((name) => typesOf(draftId, folder, name)));
    // A newer scan, or a closed draft, wins.
    if (current !== generation || model.isDisposed()) return;
    const missing = new Set<string>();
    names.forEach((name, index) => {
      const types = answered[index];
      if (!types) return;
      if (types.status === 'missing') missing.add(name);
      provide(name, types);
    });
    const markers = mentions
      .filter((mention) => missing.has(mention.packageName))
      .map((mention) => ({
        severity: monaco.MarkerSeverity.Error,
        message: `Cannot find package '${mention.packageName}'. Install it in the Packages panel.`,
        startLineNumber: mention.line,
        endLineNumber: mention.line,
        startColumn: mention.startColumn,
        endColumn: mention.endColumn,
      }));
    monaco.editor.setModelMarkers(model, MARKER_OWNER, markers);
  };
  const refresh = (): void => void update();
  const changes = model.onDidChangeContent(() => {
    clearTimeout(timer);
    timer = setTimeout(refresh, SCAN_DELAY_MS);
  });
  refreshers.add(refresh);
  // Not at once: the caller may still be building what `workingDirectory` reads.
  timer = setTimeout(refresh, 0);
  return {
    refresh,
    dispose: () => {
      clearTimeout(timer);
      changes.dispose();
      refreshers.delete(refresh);
    },
  };
}
