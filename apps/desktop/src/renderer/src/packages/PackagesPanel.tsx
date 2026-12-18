import { ChevronDown, ChevronRight, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';

import type { FoundPackage, InstalledPackage, PackageError, PackageVersions } from '../../../shared/packages.ts';
import type { Packages } from './use-packages.ts';
import { useRegistrySearch } from './use-registry-search.ts';

const ICON_SIZE = 14;
const SCRIPTS_SKIPPED =
  'Its install scripts did not run: the app never runs them. If they build native code or download files, the package may not work.';

interface VersionListProps {
  name: string;
  installedVersion: string | undefined;
  disabled: boolean;
  onInstall: (spec: string) => void;
}

/** Tags and newest versions of one package; a click installs that exact version. */
function VersionList({ name, installedVersion, disabled, onInstall }: VersionListProps) {
  const [versions, setVersions] = useState<PackageVersions | null>(null);
  const [error, setError] = useState<PackageError | null>(null);

  useEffect(() => {
    let current = true;
    void window.iskorka.packageVersions(name).then((result) => {
      if (!current) return;
      if (result.ok) setVersions(result.versions);
      else setError(result.error);
    });
    return () => {
      current = false;
    };
  }, [name]);

  if (error) return <p className="panel-error">{error.message}</p>;
  if (!versions) return <p className="panel-note">Loading versions…</p>;
  const tags = Object.entries(versions.tags);
  return (
    <div className="package-versions" data-testid="package-versions">
      {tags.length > 0 ? (
        <p className="package-tags">
          {tags.map(([tag, version]) => (
            <span key={tag}>
              {tag} {version}
            </span>
          ))}
        </p>
      ) : null}
      <ul className="package-version-list" aria-label={`Versions of ${name}`}>
        {versions.versions.map((version) => (
          <li key={version}>
            <button
              type="button"
              className={version === installedVersion ? 'package-version-button package-version-installed' : 'package-version-button'}
              title={version === installedVersion ? 'Installed' : `Install ${name}@${version}`}
              data-testid="package-version"
              data-version={version}
              disabled={disabled || version === installedVersion}
              onClick={() => onInstall(`${name}@${version}`)}
            >
              {version}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface FoundItemProps {
  found: FoundPackage;
  installedVersion: string | undefined;
  disabled: boolean;
  onInstall: (spec: string) => void;
}

function FoundItem({ found, installedVersion, disabled, onInstall }: FoundItemProps) {
  const [expanded, setExpanded] = useState(false);
  const upToDate = installedVersion === found.version;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <li className="panel-item package-item" data-testid="package-result" data-name={found.name}>
      <div className="package-row">
        <button
          type="button"
          className="panel-icon-button"
          aria-label={`Versions of ${found.name}`}
          aria-expanded={expanded}
          data-testid="package-versions-toggle"
          onClick={() => setExpanded((open) => !open)}
        >
          <Chevron size={ICON_SIZE} />
        </button>
        <span className="package-name" title={found.name}>
          {found.name}
        </span>
        <span className="package-version">{found.version}</span>
        <button type="button" className="panel-text-button" data-testid="package-install" disabled={disabled || upToDate} onClick={() => onInstall(found.name)}>
          {upToDate ? 'Installed' : installedVersion ? 'Update' : 'Install'}
        </button>
      </div>
      {found.description ? <span className="package-description">{found.description}</span> : null}
      {expanded ? <VersionList name={found.name} installedVersion={installedVersion} disabled={disabled} onInstall={onInstall} /> : null}
    </li>
  );
}

interface InstalledItemProps {
  installed: InstalledPackage;
  /** The `@types/…` package installed with it, if any. */
  typings: InstalledPackage | undefined;
  disabled: boolean;
  onRemove: (name: string) => void;
}

function InstalledItem({ installed, typings, disabled, onRemove }: InstalledItemProps) {
  return (
    <li className="panel-item package-item" data-testid="package-installed" data-name={installed.name}>
      <div className="package-row">
        <span className="package-name" title={installed.name}>
          {installed.name}
        </span>
        <span className="package-version" title={`Saved as ${installed.range}`}>
          {installed.version}
        </span>
        {installed.hasInstallScript ? (
          <span className="package-warning" role="img" aria-label={SCRIPTS_SKIPPED} title={SCRIPTS_SKIPPED} data-testid="package-install-scripts">
            <TriangleAlert size={12} />
          </span>
        ) : null}
        {typings ? (
          <span className="package-typings" title={`Typings from ${typings.name} ${typings.version}, installed and removed with it`} data-testid="package-typings">
            types
          </span>
        ) : null}
        <button type="button" className="panel-icon-button" aria-label={`Remove ${installed.name}`} data-testid="package-remove" disabled={disabled} onClick={() => onRemove(installed.name)}>
          <Trash2 size={ICON_SIZE} />
        </button>
      </div>
    </li>
  );
}

interface PackagesPanelProps {
  packages: Packages;
}

// npm packages of the package store: search the
// registry, install a version, remove. Every tab uses what is installed here
// from its next run.
export function PackagesPanel({ packages }: PackagesPanelProps) {
  const { installed, busy, error, install, remove } = packages;
  const [query, setQuery] = useState('');
  const search = useRegistrySearch(query, window.iskorka.searchPackages);
  const typed = query.trim();
  const installedVersions = new Map((installed ?? []).map((entry) => [entry.name, entry.version]));
  // An @types package that came with a package is shown on that package's row.
  const typingsOf = new Map((installed ?? []).flatMap((entry) => (entry.typesFor ? [[entry.typesFor, entry] as const] : [])));
  const listed = (installed ?? []).filter((entry) => entry.typesFor === undefined);
  const disabled = busy !== null;

  return (
    <div className="packages-panel">
      <input
        className="panel-search"
        type="search"
        placeholder="Search npm"
        aria-label="Search npm packages"
        value={query}
        data-testid="packages-search"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && typed && !disabled) install(typed);
        }}
      />
      {typed ? <p className="panel-hint">Enter installs “{typed}” as typed, e.g. dayjs@1.</p> : null}
      {busy ? (
        <p className="panel-note" role="status" data-testid="packages-status">
          {busy.action === 'install' ? `Installing ${busy.target}…` : `Removing ${busy.target}…`}
        </p>
      ) : null}
      {error ? (
        <p className="panel-error" role="alert" data-testid="packages-error">
          {error.message}
        </p>
      ) : null}
      {typed ? (
        <>
          <h3 className="panel-heading">Registry</h3>
          {search.error ? <p className="panel-error">{search.error.message}</p> : null}
          {search.results === null && !search.error ? <p className="panel-note">Searching…</p> : null}
          {search.results?.length === 0 ? <p className="panel-note">No packages found.</p> : null}
          {search.results && search.results.length > 0 ? (
            <ul className="panel-list" aria-label="Packages in the registry">
              {search.results.map((found) => (
                <FoundItem key={found.name} found={found} installedVersion={installedVersions.get(found.name)} disabled={disabled} onInstall={install} />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      <h3 className="panel-heading">Installed</h3>
      {installed && listed.length === 0 ? <p className="panel-note">No packages yet. Every tab can import what you install here.</p> : null}
      {listed.length > 0 ? (
        <ul className="panel-list" aria-label="Installed packages">
          {listed.map((entry) => (
            <InstalledItem key={entry.name} installed={entry} typings={typingsOf.get(entry.name)} disabled={disabled} onRemove={remove} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
