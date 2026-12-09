import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';

import { LICENSE_FILE_NAMES, REPOSITORY_URL, readableLicenseText } from '../../../shared/about.ts';
import type { NoticeGroup, ThirdPartyNotice } from '../../../shared/about.ts';
import type { AppInfo } from '../../../shared/ipc.ts';

const COPYRIGHT = 'MIT License, Copyright (c) 2026 Alexander Sharabarov';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A link to the system browser: the app's own window never navigates away. */
function ExternalLink({ url, testId }: { url: string; testId?: string }) {
  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    window.iskorka.openLink(url);
  };
  return (
    <a href={url} data-testid={testId} onClick={open}>
      {url.replace(/^https:\/\//, '')}
    </a>
  );
}

const matches = (notice: ThirdPartyNotice, query: string): boolean => [notice.name, notice.license, notice.note ?? ''].some((text) => text.toLowerCase().includes(query));

function NoticeBody({ notice }: { notice: ThirdPartyNotice }) {
  const { file } = notice;
  return (
    <div className="notice-body">
      {notice.note ? <span>{notice.note}</span> : null}
      {notice.homepage ? <ExternalLink url={notice.homepage} /> : null}
      {notice.texts.map(({ file: name, text }) => (
        <div key={name} className="notice-file">
          <span className="settings-hint">{name}</span>
          <pre className="notice-text" data-testid="notice-text">
            {readableLicenseText(text)}
          </pre>
        </div>
      ))}
      {file ? (
        <button type="button" data-testid="notice-open-file" onClick={() => window.iskorka.openLicenseFile(file)}>
          Open {LICENSE_FILE_NAMES[file]}
        </button>
      ) : null}
      {notice.texts.length === 0 && !file ? <span className="settings-hint">No license file of its own: the standard text of {notice.license} applies.</span> : null}
    </div>
  );
}

// A closed entry renders no text: together the texts run to hundreds of kilobytes.
function NoticeItem({ notice }: { notice: ThirdPartyNotice }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <details className="notice" data-testid="notice" data-name={notice.name} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          {notice.name}
          {notice.version ? <span className="notice-version"> {notice.version}</span> : null}
          <span className="notice-license"> · {notice.license}</span>
        </summary>
        {open ? <NoticeBody notice={notice} /> : null}
      </details>
    </li>
  );
}

// The app, its license and sources, and the licenses of
// what it ships from others: written at build time
// (scripts/generate-third-party-notices.mjs), searchable, each opened in place.
export function AboutSection({ appInfo }: { appInfo: AppInfo | null }) {
  const [groups, setGroups] = useState<readonly NoticeGroup[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  useEffect(() => {
    let current = true;
    window.iskorka.thirdPartyNotices().then(
      (notices) => {
        if (current) setGroups(notices.groups);
      },
      (error: unknown) => {
        if (current) setFailure(messageOf(error));
      },
    );
    return () => {
      current = false;
    };
  }, []);
  const typed = query.trim().toLowerCase();
  const shown = useMemo(
    () => (groups ?? []).map((group) => ({ ...group, notices: group.notices.filter((notice) => matches(notice, typed)) })).filter((group) => group.notices.length > 0),
    [groups, typed],
  );
  return (
    <>
      <fieldset data-testid="about">
        <legend>{appInfo?.name}</legend>
        <span data-testid="about-version">{appInfo ? `Version ${appInfo.version}` : ''}</span>
        <span>{COPYRIGHT}</span>
        <ExternalLink url={REPOSITORY_URL} testId="about-repository" />
      </fieldset>
      <fieldset>
        <legend>Open-source licenses</legend>
        <span className="settings-hint">The app is built on these projects. Open one to read its license.</span>
        <div className="settings-row">
          <input type="search" placeholder="Search licenses" aria-label="Search the licenses" value={query} data-testid="notices-search" onChange={(event) => setQuery(event.target.value)} />
          <button type="button" data-testid="chromium-licenses" onClick={() => window.iskorka.openLicenseFile('chromium')}>
            Chromium’s Licenses
          </button>
        </div>
        {failure ? (
          <span className="value-failure" data-testid="notices-failure">
            {failure}
          </span>
        ) : null}
        {groups === null && !failure ? <span className="settings-hint">Loading…</span> : null}
        {groups !== null && shown.length === 0 ? <span className="settings-hint">No license matches “{query.trim()}”.</span> : null}
        {shown.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h3 className="notice-group">{group.title}</h3>
            <ul className="notice-list">
              {group.notices.map((notice) => (
                <NoticeItem key={`${notice.name}@${notice.version ?? ''}`} notice={notice} />
              ))}
            </ul>
          </section>
        ))}
      </fieldset>
    </>
  );
}
