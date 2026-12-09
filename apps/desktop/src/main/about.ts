import { app, ipcMain, shell } from 'electron';
import type { WebFrameMain } from 'electron';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { LICENSE_FILES, OPEN_LICENSE_FILE_CHANNEL, OPEN_LINK_CHANNEL, THIRD_PARTY_NOTICES_CHANNEL, THIRD_PARTY_NOTICES_FILE, isHttpsUrl } from '../shared/about.ts';
import type { LicenseFile, ThirdPartyNotices } from '../shared/about.ts';
import { gleamVendorRoot } from './engine-hosts.ts';
import { guardedOn } from './main-errors.ts';

// Not `require`: electron-vite puts a `const require` shim at the top of the
// built main, and a second declaration of it in the bundle is a SyntaxError.
const requireFromMain = createRequire(import.meta.url);

/**
 * Where a license file the page does not show is. Packaged, electron-builder
 * copies Chromium's into the resources (electron-builder.yml); otherwise it
 * sits beside the Electron binary in node_modules. The Gleam release's file
 * is among the vendored Gleam files.
 */
function licenseFilePath(file: LicenseFile): string {
  if (file === 'gleam-crates') return path.join(gleamVendorRoot(), 'licences', 'gleam-licences.html');
  if (app.isPackaged) return path.join(process.resourcesPath, 'LICENSES.chromium.html');
  return path.join(path.dirname(requireFromMain.resolve('electron/package.json')), 'dist', 'LICENSES.chromium.html');
}

const isLicenseFile = (value: unknown): value is LicenseFile => LICENSE_FILES.some((file) => file === value);

/**
 * Settings → About: the notices the build wrote into out/ (one folder above
 * the built main, inside the archive when packaged), links to the system
 * browser, and the license files too large for the page.
 */
export function registerAboutIpc(mainDirectory: string, isTrustedSender: (frame: WebFrameMain | null) => boolean): void {
  // Read once: the file is part of the build and does not change while the app runs.
  let notices: Promise<ThirdPartyNotices> | null = null;
  ipcMain.handle(THIRD_PARTY_NOTICES_CHANNEL, (event): Promise<ThirdPartyNotices> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${THIRD_PARTY_NOTICES_CHANNEL}`);
    notices ??= readFile(path.join(mainDirectory, '..', THIRD_PARTY_NOTICES_FILE), 'utf8').then(
      (text) => JSON.parse(text) as ThirdPartyNotices,
      (error: unknown) => {
        notices = null;
        throw error;
      },
    );
    return notices;
  });
  guardedOn(OPEN_LINK_CHANNEL, (event, url: unknown) => {
    if (!isTrustedSender(event.senderFrame) || !isHttpsUrl(url)) {
      console.warn(`ignored ${OPEN_LINK_CHANNEL} from an untrusted sender or with a link that is not https`);
      return;
    }
    shell.openExternal(url).catch((error: unknown) => console.error(`cannot open ${url}`, error));
  });
  guardedOn(OPEN_LICENSE_FILE_CHANNEL, (event, file: unknown) => {
    if (!isTrustedSender(event.senderFrame) || !isLicenseFile(file)) {
      console.warn(`ignored ${OPEN_LICENSE_FILE_CHANNEL} from an untrusted sender or for an unknown file`);
      return;
    }
    const filePath = licenseFilePath(file);
    // openPath answers with an error message, or an empty string once the file is open.
    shell.openPath(filePath).then(
      (failure) => {
        if (failure) console.error(`cannot open ${filePath}: ${failure}`);
      },
      (error: unknown) => console.error(`cannot open ${filePath}`, error),
    );
  });
}
