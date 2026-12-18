import { useCallback, useEffect, useState } from 'react';

import type { GleamPackage, GleamPackageError, GleamPackagesProgress, GleamPackagesResult } from '../../../shared/gleam-packages.ts';
import type { PackagesBusy } from './use-packages.ts';

export interface GleamPackages {
  /** Null until the first answer of main. */
  installed: GleamPackage[] | null;
  busy: PackagesBusy | null;
  /** The step main is at: of this window's change, another window's, or a rebuild. */
  progress: GleamPackagesProgress | null;
  error: GleamPackageError | null;
  install: (spec: string) => void;
  remove: (name: string) => void;
}

// The Hex packages of Gleam tabs and the user's install or removal in
// progress, kept above the panel as the npm packages are: a change that ends
// while the panel is closed still shows its result when it opens again. The
// list is asked for once the panel first shows for a Gleam tab.
export function useGleamPackages(shown: boolean): GleamPackages {
  const [installed, setInstalled] = useState<GleamPackage[] | null>(null);
  const [busy, setBusy] = useState<PackagesBusy | null>(null);
  const [progress, setProgress] = useState<GleamPackagesProgress | null>(null);
  const [error, setError] = useState<GleamPackageError | null>(null);
  const [wanted, setWanted] = useState(false);
  if (shown && !wanted) setWanted(true);

  useEffect(() => window.iskorka.onGleamPackagesChange(setInstalled), []);
  useEffect(() => window.iskorka.onGleamPackagesProgress(setProgress), []);

  useEffect(() => {
    if (!wanted) return undefined;
    let current = true;
    void window.iskorka.listGleamPackages().then((result) => {
      if (!current) return;
      if (result.ok) setInstalled(result.installed);
      // A store left as it was at launch says why, as a failed change would.
      const problem = result.ok ? (result.problem ?? null) : result.error;
      if (problem) setError(problem);
    });
    return () => {
      current = false;
    };
  }, [wanted]);

  const perform = useCallback(async (next: PackagesBusy, change: () => Promise<GleamPackagesResult>) => {
    setBusy(next);
    setError(null);
    const result = await change();
    setBusy(null);
    if (result.ok) setInstalled(result.installed);
    else setError(result.error);
  }, []);

  const install = useCallback((spec: string) => void perform({ action: 'install', target: spec }, () => window.iskorka.installGleamPackages([spec])), [perform]);
  const remove = useCallback((name: string) => void perform({ action: 'remove', target: name }, () => window.iskorka.removeGleamPackages([name])), [perform]);
  return { installed, busy, progress, error, install, remove };
}
