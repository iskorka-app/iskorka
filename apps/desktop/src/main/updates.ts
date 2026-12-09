import semver from 'semver';

import { REPOSITORY_URL, isHttpsUrl } from '../shared/about.ts';
import { RELEASES_API, RELEASES_REPOSITORY } from '../shared/updates.ts';
import type { UpdateNotice } from '../shared/updates.ts';

// Checking for updates, without Electron: main/updates-ipc.ts hands in the
// network, the updater and the setting, so tests drive all of it with fakes.

/** The launch check waits until the window has settled: starting the app comes first. */
export const FIRST_CHECK_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** A check that takes longer than this has failed: GitHub answers in well under a second. */
export const REQUEST_TIMEOUT_MS = 10_000;

export type UpdateMode =
  /** Development builds, and tests that serve no releases: nothing is checked. */
  | { kind: 'off' }
  /** Ask the releases API at `api` and offer the install command (macOS). */
  | { kind: 'release-check'; api: string }
  /** electron-updater downloads and installs (Windows, Linux). */
  | { kind: 'self-update' };

const isHttpUrl = (value: string): boolean => URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol);

/**
 * How this copy of the app updates. `feed` is ISKORKA_UPDATE_FEED, for tests
 * only: a base URL that replaces GitHub's API and makes the release check run
 * on every platform, or anything else (the E2E launcher sets `off`) to check
 * nothing at all, so no test ever reaches GitHub, packaged ones included.
 */
export function updateMode({ platform, isPackaged, feed }: { platform: string; isPackaged: boolean; feed: string | undefined }): UpdateMode {
  if (feed !== undefined) return isHttpUrl(feed) ? { kind: 'release-check', api: feed } : { kind: 'off' };
  if (!isPackaged) return { kind: 'off' };
  if (platform === 'darwin') return { kind: 'release-check', api: RELEASES_API };
  if (platform === 'win32' || platform === 'linux') return { kind: 'self-update' };
  return { kind: 'off' };
}

export type VersionOrder = 'newer' | 'same' | 'older' | 'malformed';

/** How a release tag (v1.2.3) stands to the running version. */
export function compareReleaseTag(tag: string, current: string): VersionOrder {
  const version = semver.valid(tag);
  if (version === null || semver.valid(current) === null) return 'malformed';
  const order = semver.compare(version, current);
  return order > 0 ? 'newer' : order < 0 ? 'older' : 'same';
}

/** The part of fetch the check uses: Electron's net.fetch in the app, a fake in tests. */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface NewerRelease {
  version: string;
  /** The release's page, for "What's new". */
  url: string;
}

/**
 * The latest release, when it is newer than `current`; null when it is not.
 * GitHub's `releases/latest` is the newest published release, never a draft
 * or a prerelease; a release marked as either is not offered all the same.
 * Throws when the releases cannot be reached or read.
 */
export async function checkLatestRelease(fetch: FetchLike, api: string, current: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<NewerRelease | null> {
  const url = `${api.replace(/\/+$/, '')}/repos/${RELEASES_REPOSITORY}/releases/latest`;
  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': `Iskorka/${current}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const release = (await response.json()) as Record<string, unknown> | null;
  const tag = release?.tag_name;
  if (typeof tag !== 'string') throw new Error(`${url} answered without a tag`);
  if (release?.draft === true || release?.prerelease === true) return null;
  const order = compareReleaseTag(tag, current);
  if (order === 'malformed') throw new Error(`the latest release's tag is not a version: ${tag}`);
  if (order !== 'newer') return null;
  const page = release?.html_url;
  return { version: semver.valid(tag) ?? tag, url: isHttpsUrl(page) ? page : `${REPOSITORY_URL}/releases/tag/${encodeURIComponent(tag)}` };
}

/** Checks once FIRST_CHECK_DELAY_MS from now, then every CHECK_INTERVAL_MS; a check the setting turned off does nothing. Returns a stop. */
export function scheduleChecks(enabled: () => boolean, check: () => void): () => void {
  const tick = (): void => {
    if (enabled()) check();
  };
  let interval: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    tick();
    interval = setInterval(tick, CHECK_INTERVAL_MS);
  }, FIRST_CHECK_DELAY_MS);
  return () => {
    clearTimeout(first);
    clearInterval(interval);
  };
}

/** The part of electron-updater's autoUpdater the app uses. */
export interface SelfUpdater {
  /** Null when the updater cannot work in this copy (an unpacked Linux build, say). Downloads what it finds. */
  checkForUpdates: () => Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string }; downloadPromise?: Promise<unknown> | null } | null>;
  quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void;
}

export interface UpdateServiceOptions {
  mode: UpdateMode;
  /** The running version, app.getVersion(). */
  version: string;
  fetch: FetchLike;
  /** electron-updater's autoUpdater, loaded on the first check. */
  loadUpdater: () => Promise<SelfUpdater>;
}

/**
 * The checks and the notice they lead to. A check the user asked for (the
 * menu) reports every outcome; a scheduled one shows only an update, and an
 * update the user put off with Later stays hidden until a newer one turns up
 * or the app starts again.
 */
export class UpdateService {
  private current: UpdateNotice | null = null;
  private readonly listeners = new Set<(notice: UpdateNotice | null) => void>();
  /** One check at a time: a second one waits for the first rather than asking twice at once. */
  private queue: Promise<void> = Promise.resolve();
  private stopSchedule: (() => void) | null = null;
  private updater: Promise<SelfUpdater> | null = null;
  /** The version Later put off. */
  private dismissed: string | null = null;
  private downloading: string | null = null;
  private downloaded: string | null = null;
  private readonly options: UpdateServiceOptions;

  constructor(options: UpdateServiceOptions) {
    this.options = options;
  }

  /** False where nothing is checked (development builds): the menu's Check for Updates… is then off. */
  get checks(): boolean {
    return this.options.mode.kind !== 'off';
  }

  notice(): UpdateNotice | null {
    return this.current;
  }

  onChange(listener: (notice: UpdateNotice | null) => void): void {
    this.listeners.add(listener);
  }

  /** Starts the checks of the whole run; once, however many windows open. */
  start(enabled: () => boolean): void {
    if (this.stopSchedule || !this.checks) return;
    this.stopSchedule = scheduleChecks(enabled, () => void this.check({ manual: false }));
  }

  stop(): void {
    this.stopSchedule?.();
    this.stopSchedule = null;
  }

  check({ manual }: { manual: boolean }): Promise<void> {
    if (!this.checks) return Promise.resolve();
    if (manual) this.show({ kind: 'checking' });
    this.queue = this.queue.then(() => this.run(manual));
    return this.queue;
  }

  /** Later, or Dismiss: an update stays hidden until a newer one or the next launch. */
  dismiss(): void {
    if (this.current?.kind === 'available' || this.current?.kind === 'ready') this.dismissed = this.current.version;
    this.show(null);
  }

  /** Restart to Update: installs quietly and starts the new version. */
  restart(): void {
    if (this.downloaded === null || this.updater === null) return;
    this.updater.then(
      (updater) => updater.quitAndInstall(true, true),
      (error: unknown) => console.error('cannot install the update', error),
    );
  }

  private async run(manual: boolean): Promise<void> {
    try {
      const { mode } = this.options;
      if (mode.kind === 'release-check') await this.checkRelease(mode.api, manual);
      else if (mode.kind === 'self-update') await this.checkSelfUpdate(manual);
    } catch (error) {
      console.warn('cannot check for updates', error);
      if (manual) this.show({ kind: 'failed' });
    }
  }

  private async checkRelease(api: string, manual: boolean): Promise<void> {
    const newer = await checkLatestRelease(this.options.fetch, api, this.options.version);
    if (newer) this.offer({ kind: 'available', version: newer.version, url: newer.url }, manual);
    else if (manual) this.show({ kind: 'latest', version: this.options.version });
  }

  private async checkSelfUpdate(manual: boolean): Promise<void> {
    const updater = await this.loadUpdater();
    const result = await updater.checkForUpdates();
    if (!result) throw new Error('the updater does not work in this copy of the app');
    const { version } = result.updateInfo;
    if (!result.isUpdateAvailable) {
      if (manual) this.show({ kind: 'latest', version: this.options.version });
      return;
    }
    if (this.downloaded === version) {
      this.offer({ kind: 'ready', version }, manual);
      return;
    }
    if (manual) this.show({ kind: 'downloading', version });
    // A check during the download gets the same download back.
    if (this.downloading === version || !result.downloadPromise) return;
    this.downloading = version;
    result.downloadPromise.then(
      () => {
        this.downloaded = version;
        this.offer({ kind: 'ready', version }, false);
      },
      (error: unknown) => {
        console.warn(`cannot download version ${version}`, error);
        // Said only to someone who watches it download.
        if (this.current?.kind === 'downloading') this.show({ kind: 'failed' });
      },
    ).finally(() => {
      if (this.downloading === version) this.downloading = null;
    });
  }

  private loadUpdater(): Promise<SelfUpdater> {
    this.updater ??= this.options.loadUpdater().catch((error: unknown) => {
      this.updater = null;
      throw error;
    });
    return this.updater;
  }

  /** An update: shown, unless Later put this version off and the user did not ask. */
  private offer(notice: Extract<UpdateNotice, { version: string }>, manual: boolean): void {
    if (manual || notice.version !== this.dismissed) this.show(notice);
  }

  private show(notice: UpdateNotice | null): void {
    this.current = notice;
    for (const listener of this.listeners) listener(notice);
  }
}
