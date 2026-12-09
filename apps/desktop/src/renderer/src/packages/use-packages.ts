import { useCallback, useEffect, useState } from 'react';

import type { InstalledPackage, PackageError, PackagesResult } from '../../../shared/packages.ts';

/** What the installer is doing for the user right now. */
export interface PackagesBusy {
  action: 'install' | 'remove';
  /** The spec or name it works on. */
  target: string;
}

export interface Packages {
  /** Null until the first answer of the installer. */
  installed: InstalledPackage[] | null;
  busy: PackagesBusy | null;
  error: PackageError | null;
  install: (spec: string) => void;
  remove: (name: string) => void;
}

// The installed packages and the user's install or removal in progress. Kept
// above the packages panel, so an install that ends after the panel was
// closed still shows its result when it opens again. The list is asked for
// only once the panel is first shown: asking starts the installer process,
// which an app that never touches packages does not need.
export function usePackages(shown: boolean): Packages {
  const [installed, setInstalled] = useState<InstalledPackage[] | null>(null);
  const [busy, setBusy] = useState<PackagesBusy | null>(null);
  const [error, setError] = useState<PackageError | null>(null);
  const [wanted, setWanted] = useState(false);
  if (shown && !wanted) setWanted(true);

  useEffect(() => window.iskorka.onPackagesChange(setInstalled), []);

  useEffect(() => {
    if (!wanted) return undefined;
    let current = true;
    void window.iskorka.listPackages().then((result) => {
      if (!current) return;
      if (result.ok) setInstalled(result.installed);
      else setError(result.error);
    });
    return () => {
      current = false;
    };
  }, [wanted]);

  const perform = useCallback(async (next: PackagesBusy, change: () => Promise<PackagesResult>) => {
    setBusy(next);
    setError(null);
    const result = await change();
    setBusy(null);
    if (result.ok) setInstalled(result.installed);
    else setError(result.error);
  }, []);

  const install = useCallback(
    (spec: string) => void perform({ action: 'install', target: spec }, () => window.iskorka.installPackages([spec])),
    [perform],
  );
  const remove = useCallback(
    (name: string) => void perform({ action: 'remove', target: name }, () => window.iskorka.removePackages([name])),
    [perform],
  );
  return { installed, busy, error, install, remove };
}
