import { ipcMain } from 'electron';
import type { WebFrameMain } from 'electron';

import {
  GLEAM_PACKAGES_CHANGED_CHANNEL,
  GLEAM_PACKAGES_INSTALL_CHANNEL,
  GLEAM_PACKAGES_LIST_CHANNEL,
  GLEAM_PACKAGES_REMOVE_CHANNEL,
  GLEAM_PACKAGES_SEARCH_CHANNEL,
  GLEAM_PACKAGES_VERSIONS_CHANNEL,
  GLEAM_PACKAGE_SPEC,
  MAX_GLEAM_PACKAGES_PER_REQUEST,
  MAX_GLEAM_SEARCH_LENGTH,
} from '../shared/gleam-packages.ts';
import type { GleamPackagesResult, GleamSearchResult, GleamVersionsResult } from '../shared/gleam-packages.ts';
import { sendToAllWindows } from './broadcast.ts';
import type { GleamPackageStore } from './gleam-packages.ts';
import type { HexSearch } from './hex-search.ts';

/** A non-empty list of package specs as `gleam add` takes them; else undefined. */
function specList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_GLEAM_PACKAGES_PER_REQUEST) return undefined;
  return value.every((item) => typeof item === 'string' && GLEAM_PACKAGE_SPEC.test(item)) ? (value as string[]) : undefined;
}

const INVALID: GleamPackagesResult = { ok: false, error: { code: 'EINVALIDSPEC', message: 'Expected a list of Hex package names.' } };

/**
 * The Gleam package store's IPC. After a change the compiler reads the
 * packages again (`reload`, which settles once it has), and only then every
 * window hears of it: its Gleam tabs run again with the new set.
 */
export function registerGleamPackagesIpc(store: GleamPackageStore, hex: HexSearch, reload: () => Promise<void>, isTrustedSender: (frame: WebFrameMain | null) => boolean): void {
  const trusted = (frame: WebFrameMain | null, channel: string): void => {
    if (!isTrustedSender(frame)) throw new Error(`untrusted IPC sender for ${channel}`);
  };
  const changed = async (result: GleamPackagesResult): Promise<GleamPackagesResult> => {
    if (!result.ok) return result;
    await reload();
    sendToAllWindows(GLEAM_PACKAGES_CHANGED_CHANNEL, result.installed);
    return result;
  };
  ipcMain.handle(GLEAM_PACKAGES_LIST_CHANNEL, (event) => {
    trusted(event.senderFrame, GLEAM_PACKAGES_LIST_CHANNEL);
    return store.list();
  });
  ipcMain.handle(GLEAM_PACKAGES_SEARCH_CHANNEL, (event, text: unknown): GleamSearchResult | Promise<GleamSearchResult> => {
    trusted(event.senderFrame, GLEAM_PACKAGES_SEARCH_CHANNEL);
    if (typeof text !== 'string' || text.trim().length === 0 || text.length > MAX_GLEAM_SEARCH_LENGTH) return { ok: false, error: { code: 'EINVALIDSPEC', message: 'Expected search text.' } };
    return hex.search(text.trim());
  });
  ipcMain.handle(GLEAM_PACKAGES_VERSIONS_CHANNEL, (event, name: unknown): GleamVersionsResult | Promise<GleamVersionsResult> => {
    trusted(event.senderFrame, GLEAM_PACKAGES_VERSIONS_CHANNEL);
    if (typeof name !== 'string' || !GLEAM_PACKAGE_SPEC.test(name) || name.includes('@')) return { ok: false, error: { code: 'EINVALIDSPEC', message: 'Expected a Hex package name.' } };
    return hex.versions(name);
  });
  ipcMain.handle(GLEAM_PACKAGES_INSTALL_CHANNEL, async (event, specs: unknown) => {
    trusted(event.senderFrame, GLEAM_PACKAGES_INSTALL_CHANNEL);
    const valid = specList(specs);
    return valid ? changed(await store.install(valid)) : INVALID;
  });
  ipcMain.handle(GLEAM_PACKAGES_REMOVE_CHANNEL, async (event, names: unknown) => {
    trusted(event.senderFrame, GLEAM_PACKAGES_REMOVE_CHANNEL);
    const valid = specList(names);
    return valid ? changed(await store.remove(valid)) : INVALID;
  });
}
