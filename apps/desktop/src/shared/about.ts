// Settings → About: the app, and the licenses of what it ships from others.
// scripts/generate-third-party-notices.mjs writes the notices on every build;
// main reads them and opens what the page cannot (links, large license files).

/** The notices file, in out/ beside the builds: written by the main build, packed with out/**. */
export const THIRD_PARTY_NOTICES_FILE = 'third-party-notices.json';

/** Renderer → main: the third-party notices. */
export const THIRD_PARTY_NOTICES_CHANNEL = 'about:third-party-notices';
/** Renderer → main: open an https link in the system browser (payload: the URL). */
export const OPEN_LINK_CHANNEL = 'about:open-link';
/** Renderer → main: open a license file the app ships but does not show (payload: a LicenseFile). */
export const OPEN_LICENSE_FILE_CHANNEL = 'about:open-license-file';

/** Where the app's sources live. */
export const REPOSITORY_URL = 'https://github.com/iskorka-app/iskorka';

/**
 * License files too large to show in the page, opened in the default app:
 * Chromium's (several MB of HTML) and the Gleam release's file for the Rust
 * crates inside its compiler. Main knows where each is; the page names them only.
 */
export const LICENSE_FILES = ['chromium', 'gleam-crates'] as const;
export type LicenseFile = (typeof LICENSE_FILES)[number];

/** File names of the license files, as the page shows them. */
export const LICENSE_FILE_NAMES: Readonly<Record<LicenseFile, string>> = {
  chromium: 'LICENSES.chromium.html',
  'gleam-crates': 'gleam-licences.html',
};

export interface NoticeText {
  /** The file it comes from: LICENSE, NOTICE, ThirdPartyNotices.txt… */
  file: string;
  text: string;
}

export interface ThirdPartyNotice {
  /** The npm package's name, or the component's own. */
  name: string;
  /** Null where there is no single version (a theme's palette, Chromium). */
  version: string | null;
  /** An SPDX expression, or a short phrase where none fits. */
  license: string;
  /** An https URL, or null when none is known. */
  homepage: string | null;
  /** What the name does not say: the font a package carries, an attribution, where a palette comes from. */
  note: string | null;
  /** The license and notice files as the component ships them; empty when it has none and its license's standard text applies. */
  texts: readonly NoticeText[];
  /** A license file the app opens instead of showing it. */
  file: LicenseFile | null;
}

export interface NoticeGroup {
  title: string;
  notices: readonly ThirdPartyNotice[];
}

export interface ThirdPartyNotices {
  groups: readonly NoticeGroup[];
}

/** Longer than any link the page has; a longer one is not from it. */
const MAX_URL_LENGTH = 2048;

/** The only links main opens: https, without credentials. */
export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '';
}

/** A line that starts an item of a list: "1.", "(a)", "-", "*", "•". */
const LIST_ITEM = /^(\d+[.)]|\(?[a-z0-9]{1,3}\)|[-*•])\s/i;
/** Columns of a table, or a line drawn with punctuation: kept as they are. */
const LAID_OUT = /\S {3,}\S|^[\W_]{3,}$/;

/**
 * A license text for a narrow column. License files wrap their lines at about
 * 80 characters; wrapped again by a column narrower than that, they come out
 * ragged. Each paragraph becomes one flowing line instead, list items start
 * on lines of their own, and a paragraph laid out in columns stays as it is.
 * The words are the file's own; only line breaks and shared indentation go.
 */
export function readableLicenseText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const indents = lines.filter((line) => line.trim() !== '').map((line) => /^ */.exec(line)?.[0].length ?? 0);
  const shared = indents.length === 0 ? 0 : Math.min(...indents);
  const paragraphs = lines
    .map((line) => line.slice(shared).trimEnd())
    .join('\n')
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/^\n+|\n+$/g, ''))
    .filter((paragraph) => paragraph !== '');
  return paragraphs
    .map((paragraph) => {
      const own = paragraph.split('\n');
      if (own.some((line) => LAID_OUT.test(line))) return paragraph;
      return own.reduce((joined, line, index) => {
        const trimmed = line.trim();
        if (index === 0) return trimmed;
        return LIST_ITEM.test(trimmed) ? `${joined}\n${trimmed}` : `${joined} ${trimmed}`;
      }, '');
    })
    .join('\n\n');
}
