import { afterEach, describe, expect, it, vi } from 'vitest';

import { CHECK_INTERVAL_MS, FIRST_CHECK_DELAY_MS, UpdateService, checkLatestRelease, compareReleaseTag, updateMode } from '../src/main/updates.ts';
import type { FetchLike, SelfUpdater, UpdateMode } from '../src/main/updates.ts';
import type { UpdateNotice } from '../src/shared/updates.ts';

const API = 'https://api.example.test';
const LATEST = `${API}/repos/iskorka-app/iskorka/releases/latest`;
const CURRENT = '1.2.0';

interface FakeRelease {
  status?: number;
  body?: unknown;
}

const release = (tag: string, extra: Record<string, unknown> = {}): FakeRelease => ({
  body: { tag_name: tag, html_url: `https://github.com/iskorka-app/iskorka/releases/tag/${tag}`, draft: false, prerelease: false, ...extra },
});

/** A fetch that answers every request with `answer()` and records what it was asked. */
function fakeFetch(answer: () => FakeRelease | Error = () => release('v1.2.0')) {
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetch: FetchLike = async (url, init) => {
    requests.push({ url, headers: init.headers });
    const answered = answer();
    if (answered instanceof Error) throw answered;
    return { ok: (answered.status ?? 200) === 200, status: answered.status ?? 200, json: async () => answered.body };
  };
  return { fetch, requests };
}

describe('compareReleaseTag', () => {
  it.each([
    ['v1.3.0', 'newer'],
    ['v2.0.0', 'newer'],
    ['v1.2.0', 'same'],
    ['1.2.0', 'same'],
    ['v1.1.9', 'older'],
    ['v1.2.0-beta.1', 'older'],
  ] as const)('should find %s %s than 1.2.0', (tag, order) => {
    expect(compareReleaseTag(tag, CURRENT)).toBe(order);
  });

  it.each(['latest', 'v1.2', 'release-1.3.0', ''])('should call the tag %j malformed', (tag) => {
    expect(compareReleaseTag(tag, CURRENT)).toBe('malformed');
  });
});

describe('updateMode', () => {
  it('should check nothing in development', () => {
    for (const platform of ['darwin', 'win32', 'linux']) expect(updateMode({ platform, isPackaged: false, feed: undefined })).toEqual({ kind: 'off' });
  });

  it('should ask GitHub on macOS and let electron-updater update Windows and Linux', () => {
    expect(updateMode({ platform: 'darwin', isPackaged: true, feed: undefined })).toEqual({ kind: 'release-check', api: 'https://api.github.com' });
    expect(updateMode({ platform: 'win32', isPackaged: true, feed: undefined })).toEqual({ kind: 'self-update' });
    expect(updateMode({ platform: 'linux', isPackaged: true, feed: undefined })).toEqual({ kind: 'self-update' });
    expect(updateMode({ platform: 'freebsd', isPackaged: true, feed: undefined })).toEqual({ kind: 'off' });
  });

  it("should use a test's feed on every platform, packaged or not, and check nothing for a feed that is not a URL", () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      expect(updateMode({ platform, isPackaged: false, feed: 'http://127.0.0.1:4321' })).toEqual({ kind: 'release-check', api: 'http://127.0.0.1:4321' });
      expect(updateMode({ platform, isPackaged: true, feed: 'off' })).toEqual({ kind: 'off' });
    }
  });
});

describe('checkLatestRelease', () => {
  it("should ask for the repository's latest release, as GitHub's API expects", async () => {
    const { fetch, requests } = fakeFetch();
    await checkLatestRelease(fetch, `${API}/`, CURRENT);
    expect(requests).toEqual([
      { url: LATEST, headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Iskorka/1.2.0' } },
    ]);
  });

  it('should answer a newer release with its version and page', async () => {
    const { fetch } = fakeFetch(() => release('v1.3.0'));
    expect(await checkLatestRelease(fetch, API, CURRENT)).toEqual({ version: '1.3.0', url: 'https://github.com/iskorka-app/iskorka/releases/tag/v1.3.0' });
  });

  it('should answer null for the same or an older release', async () => {
    expect(await checkLatestRelease(fakeFetch(() => release('v1.2.0')).fetch, API, CURRENT)).toBeNull();
    expect(await checkLatestRelease(fakeFetch(() => release('v1.0.0')).fetch, API, CURRENT)).toBeNull();
  });

  it('should not offer a draft or a prerelease', async () => {
    expect(await checkLatestRelease(fakeFetch(() => release('v9.0.0', { draft: true })).fetch, API, CURRENT)).toBeNull();
    expect(await checkLatestRelease(fakeFetch(() => release('v9.0.0', { prerelease: true })).fetch, API, CURRENT)).toBeNull();
  });

  it("should link the repository's release page when the answer has no https page", async () => {
    const { fetch } = fakeFetch(() => release('v1.3.0', { html_url: 'javascript:alert(1)' }));
    expect(await checkLatestRelease(fetch, API, CURRENT)).toEqual({ version: '1.3.0', url: 'https://github.com/iskorka-app/iskorka/releases/tag/v1.3.0' });
  });

  it('should fail on an answer other than 200', async () => {
    await expect(checkLatestRelease(fakeFetch(() => ({ status: 403, body: { message: 'rate limited' } })).fetch, API, CURRENT)).rejects.toThrow(/answered 403/);
    await expect(checkLatestRelease(fakeFetch(() => ({ status: 404, body: {} })).fetch, API, CURRENT)).rejects.toThrow(/answered 404/);
  });

  it('should fail on a tag that is not a version or an answer without one', async () => {
    await expect(checkLatestRelease(fakeFetch(() => release('nightly')).fetch, API, CURRENT)).rejects.toThrow(/not a version/);
    await expect(checkLatestRelease(fakeFetch(() => ({ body: null })).fetch, API, CURRENT)).rejects.toThrow(/without a tag/);
  });

  it('should give up when the answer takes longer than the timeout', async () => {
    const hanging: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    await expect(checkLatestRelease(hanging, API, CURRENT, 20)).rejects.toThrow(/timeout|aborted/i);
  });
});

/** A service with its notices recorded. */
function service(mode: UpdateMode, options: { fetch?: FetchLike; updater?: SelfUpdater } = {}) {
  const loadUpdater = vi.fn(async () => {
    if (!options.updater) throw new Error('no updater in this test');
    return options.updater;
  });
  const updates = new UpdateService({ mode, version: CURRENT, fetch: options.fetch ?? fakeFetch().fetch, loadUpdater });
  const notices: Array<UpdateNotice | null> = [];
  updates.onChange((notice) => notices.push(notice));
  return { updates, notices, loadUpdater };
}

const RELEASE_CHECK: UpdateMode = { kind: 'release-check', api: API };

describe('UpdateService scheduling', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should check once the launch has settled and then every 6 hours', async () => {
    vi.useFakeTimers();
    const { fetch, requests } = fakeFetch();
    const { updates } = service(RELEASE_CHECK, { fetch });
    updates.start(() => true);
    // Another window opening does not start a second schedule.
    updates.start(() => true);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
    expect(requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(requests).toHaveLength(3);
    updates.stop();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(requests).toHaveLength(3);
  });

  it('should make no request while the setting is off, and follow it when it changes', async () => {
    vi.useFakeTimers();
    const { fetch, requests } = fakeFetch();
    const { updates } = service(RELEASE_CHECK, { fetch });
    let enabled = false;
    updates.start(() => enabled);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + 2 * CHECK_INTERVAL_MS);
    expect(requests).toHaveLength(0);
    enabled = true;
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(requests).toHaveLength(1);
    updates.stop();
  });

  it('should schedule nothing and refuse checks where the app checks nothing', async () => {
    vi.useFakeTimers();
    const { fetch, requests } = fakeFetch();
    const { updates, notices, loadUpdater } = service({ kind: 'off' }, { fetch });
    expect(updates.checks).toBe(false);
    updates.start(() => true);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + CHECK_INTERVAL_MS);
    await updates.check({ manual: true });
    expect(requests).toHaveLength(0);
    expect(loadUpdater).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });
});

describe('UpdateService with the release check', () => {
  it('should offer a newer release and keep it hidden after Later until a newer one turns up', async () => {
    let tag = 'v1.3.0';
    const { updates, notices } = service(RELEASE_CHECK, { fetch: fakeFetch(() => release(tag)).fetch });
    await updates.check({ manual: false });
    const available = { kind: 'available', version: '1.3.0', url: 'https://github.com/iskorka-app/iskorka/releases/tag/v1.3.0' };
    expect(updates.notice()).toEqual(available);
    updates.dismiss();
    expect(updates.notice()).toBeNull();
    await updates.check({ manual: false });
    expect(updates.notice()).toBeNull();
    tag = 'v1.4.0';
    await updates.check({ manual: false });
    expect(updates.notice()).toMatchObject({ kind: 'available', version: '1.4.0' });
    expect(notices).toEqual([available, null, expect.objectContaining({ version: '1.4.0' })]);
  });

  it('should show a release put off with Later again when the user checks', async () => {
    const { updates } = service(RELEASE_CHECK, { fetch: fakeFetch(() => release('v1.3.0')).fetch });
    await updates.check({ manual: false });
    updates.dismiss();
    await updates.check({ manual: true });
    expect(updates.notice()).toMatchObject({ kind: 'available', version: '1.3.0' });
  });

  it('should say what a check the user asked for found, and keep scheduled ones quiet', async () => {
    let answer: FakeRelease | Error = release('v1.2.0');
    const { updates, notices } = service(RELEASE_CHECK, { fetch: fakeFetch(() => answer).fetch });
    await updates.check({ manual: false });
    expect(notices).toEqual([]);
    await updates.check({ manual: true });
    expect(notices).toEqual([{ kind: 'checking' }, { kind: 'latest', version: CURRENT }]);
    updates.dismiss();
    answer = new Error('getaddrinfo ENOTFOUND api.github.com');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await updates.check({ manual: false });
    expect(updates.notice()).toBeNull();
    await updates.check({ manual: true });
    expect(updates.notice()).toEqual({ kind: 'failed' });
    vi.restoreAllMocks();
  });
});

/** Resolves or rejects when the test says. */
function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** electron-updater's autoUpdater as the service sees it: what it finds, and its download. */
function fakeUpdater(found: { version: string; download?: Promise<void> } | 'none' | 'inactive') {
  const updater = {
    checkForUpdates: vi.fn(async () => {
      if (found === 'inactive') return null;
      if (found === 'none') return { isUpdateAvailable: false, updateInfo: { version: CURRENT } };
      return { isUpdateAvailable: true, updateInfo: { version: found.version }, downloadPromise: found.download ?? Promise.resolve() };
    }),
    quitAndInstall: vi.fn(),
  };
  return updater;
}

const SELF_UPDATE: UpdateMode = { kind: 'self-update' };

describe('UpdateService with electron-updater', () => {
  it('should load electron-updater on the first check only, and say nothing until the download is done', async () => {
    const download = deferred();
    const updater = fakeUpdater({ version: '1.3.0', download: download.promise });
    const { updates, notices, loadUpdater } = service(SELF_UPDATE, { updater });
    expect(loadUpdater).not.toHaveBeenCalled();
    await updates.check({ manual: false });
    expect(notices).toEqual([]);
    download.resolve();
    await vi.waitFor(() => expect(updates.notice()).toEqual({ kind: 'ready', version: '1.3.0' }));
    await updates.check({ manual: false });
    expect(loadUpdater).toHaveBeenCalledTimes(1);
  });

  it('should quit and install the downloaded update on Restart, quietly, and start the new version', async () => {
    const updater = fakeUpdater({ version: '1.3.0' });
    const { updates } = service(SELF_UPDATE, { updater });
    updates.restart();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await updates.check({ manual: false });
    await vi.waitFor(() => expect(updates.notice()).toEqual({ kind: 'ready', version: '1.3.0' }));
    updates.restart();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true));
  });

  it('should keep a downloaded update put off with Later hidden from scheduled checks, and show it to the user who checks', async () => {
    const updater = fakeUpdater({ version: '1.3.0' });
    const { updates } = service(SELF_UPDATE, { updater });
    await updates.check({ manual: false });
    await vi.waitFor(() => expect(updates.notice()).toEqual({ kind: 'ready', version: '1.3.0' }));
    updates.dismiss();
    await updates.check({ manual: false });
    expect(updates.notice()).toBeNull();
    await updates.check({ manual: true });
    expect(updates.notice()).toEqual({ kind: 'ready', version: '1.3.0' });
  });

  it('should show a check the user asked for downloading, then ready', async () => {
    const download = deferred();
    const { updates, notices } = service(SELF_UPDATE, { updater: fakeUpdater({ version: '1.3.0', download: download.promise }) });
    await updates.check({ manual: true });
    expect(updates.notice()).toEqual({ kind: 'downloading', version: '1.3.0' });
    download.resolve();
    await vi.waitFor(() => expect(updates.notice()).toEqual({ kind: 'ready', version: '1.3.0' }));
    expect(notices).toEqual([{ kind: 'checking' }, { kind: 'downloading', version: '1.3.0' }, { kind: 'ready', version: '1.3.0' }]);
  });

  it('should tell the user watching a download that it failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const download = deferred();
    const { updates } = service(SELF_UPDATE, { updater: fakeUpdater({ version: '1.3.0', download: download.promise }) });
    await updates.check({ manual: true });
    download.reject(new Error('connection reset'));
    await vi.waitFor(() => expect(updates.notice()).toEqual({ kind: 'failed' }));
    vi.restoreAllMocks();
  });

  it('should say the version is the latest when nothing is newer, and that it could not check where the updater does not work', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const latest = service(SELF_UPDATE, { updater: fakeUpdater('none') });
    await latest.updates.check({ manual: true });
    expect(latest.updates.notice()).toEqual({ kind: 'latest', version: CURRENT });
    const inactive = service(SELF_UPDATE, { updater: fakeUpdater('inactive') });
    await inactive.updates.check({ manual: false });
    expect(inactive.notices).toEqual([]);
    await inactive.updates.check({ manual: true });
    expect(inactive.updates.notice()).toEqual({ kind: 'failed' });
    vi.restoreAllMocks();
  });
});
