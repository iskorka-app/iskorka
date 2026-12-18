import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { GLEAM_PACKAGE_SPEC } from '../../../shared/gleam-packages.ts';
import type { FoundGleamPackage, GleamPackage, GleamPackageError } from '../../../shared/gleam-packages.ts';
import type { GleamPackages } from './use-gleam-packages.ts';
import { useRegistrySearch } from './use-registry-search.ts';

const ICON_SIZE = 14;

interface VersionListProps {
  name: string;
  installedVersion: string | undefined;
  disabled: boolean;
  onInstall: (spec: string) => void;
}

/** A package's versions on Hex; a click requires that one or a newer compatible one, as `gleam add name@version` does. */
function VersionList({ name, installedVersion, disabled, onInstall }: VersionListProps) {
  const [versions, setVersions] = useState<string[] | null>(null);
  const [error, setError] = useState<GleamPackageError | null>(null);

  useEffect(() => {
    let current = true;
    void window.iskorka.gleamPackageVersions(name).then((result) => {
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
  return (
    <div className="package-versions" data-testid="package-versions">
      <ul className="package-version-list" aria-label={`Versions of ${name}`}>
        {versions.map((version) => (
          <li key={version}>
            <button
              type="button"
              className={version === installedVersion ? 'package-version-button package-version-installed' : 'package-version-button'}
              title={version === installedVersion ? 'Installed' : `Install ${name} ${version} or a newer compatible version`}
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
  found: FoundGleamPackage;
  installedVersion: string | undefined;
  disabled: boolean;
  onInstall: (spec: string) => void;
}

function FoundItem({ found, installedVersion, disabled, onInstall }: FoundItemProps) {
  const [expanded, setExpanded] = useState(false);
  const installed = installedVersion !== undefined;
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
        <button type="button" className="panel-text-button" data-testid="package-install" disabled={disabled || installed} onClick={() => onInstall(found.name)}>
          {installed ? 'Installed' : 'Install'}
        </button>
      </div>
      {found.description ? <span className="package-description">{found.description}</span> : null}
      {expanded ? <VersionList name={found.name} installedVersion={installedVersion} disabled={disabled} onInstall={onInstall} /> : null}
    </li>
  );
}

interface InstalledItemProps {
  installed: GleamPackage;
  disabled: boolean;
  onRemove: (name: string) => void;
}

function InstalledItem({ installed, disabled, onRemove }: InstalledItemProps) {
  return (
    <li className="panel-item package-item" data-testid="package-installed" data-name={installed.name}>
      <div className="package-row">
        <span className="package-name" title={installed.name}>
          {installed.name}
        </span>
        <span className="package-version" title={`Required as ${installed.requirement}`}>
          {installed.version ?? installed.requirement}
        </span>
        <button type="button" className="panel-icon-button" aria-label={`Remove ${installed.name}`} data-testid="package-remove" disabled={disabled} onClick={() => onRemove(installed.name)}>
          <Trash2 size={ICON_SIZE} />
        </button>
      </div>
    </li>
  );
}

interface GleamPackagesPanelProps {
  packages: GleamPackages;
}

// Hex packages of Gleam tabs: search Gleam packages on Hex, install with the
// app's gleam, remove. Every Gleam tab uses what is installed here from its
// next run, on both targets.
export function GleamPackagesPanel({ packages }: GleamPackagesPanelProps) {
  const { installed, busy, error, install, remove } = packages;
  const [query, setQuery] = useState('');
  const search = useRegistrySearch(query, window.iskorka.searchGleamPackages);
  const typed = query.trim();
  const installable = GLEAM_PACKAGE_SPEC.test(typed);
  const installedVersions = new Map((installed ?? []).map((entry) => [entry.name, entry.version ?? entry.requirement]));
  const disabled = busy !== null;

  return (
    <div className="packages-panel">
      <input
        className="panel-search"
        type="search"
        placeholder="Search Hex"
        aria-label="Search Hex packages"
        value={query}
        data-testid="packages-search"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && installable && !disabled) install(typed);
        }}
      />
      {typed ? (
        <p className="panel-hint">{installable ? `Enter installs “${typed}” as typed, e.g. lustre@5.` : 'Hex package names are lowercase letters, digits and underscores.'}</p>
      ) : null}
      {busy ? (
        <p className="panel-note" role="status" data-testid="packages-status">
          {busy.action === 'install' ? `Installing ${busy.target}…` : `Removing ${busy.target}…`}
        </p>
      ) : null}
      {error ? (
        <p className="panel-error panel-error-block" role="alert" data-testid="packages-error">
          {error.message}
        </p>
      ) : null}
      {typed ? (
        <>
          <h3 className="panel-heading">Hex</h3>
          {search.error ? <p className="panel-error">{search.error.message}</p> : null}
          {search.results === null && !search.error ? <p className="panel-note">Searching…</p> : null}
          {search.results?.length === 0 ? <p className="panel-note">No Gleam packages found.</p> : null}
          {search.results && search.results.length > 0 ? (
            <ul className="panel-list" aria-label="Gleam packages on Hex">
              {search.results.map((found) => (
                <FoundItem key={found.name} found={found} installedVersion={installedVersions.get(found.name)} disabled={disabled} onInstall={install} />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      <h3 className="panel-heading">Installed</h3>
      {installed && installed.length === 0 ? <p className="panel-note">No packages yet. Every Gleam tab can import what you install here.</p> : null}
      {installed && installed.length > 0 ? (
        <ul className="panel-list" aria-label="Installed packages">
          {installed.map((entry) => (
            <InstalledItem key={entry.name} installed={entry} disabled={disabled} onRemove={remove} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
