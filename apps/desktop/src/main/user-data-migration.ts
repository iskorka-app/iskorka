import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

// The app was called coderunners before it became Iskorka: `pnpm start` kept
// its profile under the package name, a packaged build under the product name.
// Both sit next to the new profile in the same appData folder.
export const OLD_PROFILE_NAMES: readonly string[] = [path.join('@coderunners', 'desktop'), 'coderunners'];

// What the app itself keeps in its profile. Chromium's files stay behind, and
// so do the caches that hold absolute paths and rebuild on their own
// (beam-runner, browser-deps).
const STATE_FILES = ['settings.json', 'drafts.json', 'environment.json', 'recent-files.json'];
const OWN_ENTRIES = [...STATE_FILES, 'drafts', 'snippets', 'package-store', 'download-cache'];

const lastUsed = (profile: string): number =>
  Math.max(0, ...STATE_FILES.map((file) => path.join(profile, file)).filter((file) => existsSync(file)).map((file) => statSync(file).mtimeMs));

const hasState = (profile: string): boolean => STATE_FILES.some((file) => existsSync(path.join(profile, file)));

/**
 * Moves the app's files from an old profile into `target` on the first start
 * under the new name, so drafts, settings, snippets and packages carry over.
 * Of several old profiles the most recently used one wins. Nothing moves once
 * `target` has state of its own. Answers the profile it moved from.
 */
export function migrateUserData(target: string, oldProfiles: readonly string[]): string | undefined {
  if (hasState(target)) return undefined;
  const source = oldProfiles.filter(hasState).sort((a, b) => lastUsed(b) - lastUsed(a))[0];
  if (source === undefined) return undefined;
  mkdirSync(target, { recursive: true });
  for (const entry of OWN_ENTRIES) {
    const from = path.join(source, entry);
    const to = path.join(target, entry);
    if (!existsSync(from) || existsSync(to)) continue;
    try {
      renameSync(from, to);
    } catch (error) {
      // What could not move stays in the old profile, not lost.
      console.error(`cannot move ${entry} from ${source}`, error);
    }
  }
  return source;
}
