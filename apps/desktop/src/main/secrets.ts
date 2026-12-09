import { safeStorage } from 'electron';

import type { Secrets } from './environment-store.ts';

// Lets tests reach the "no keyring" state on any platform; Linux CI gets there
// for real with --password-store=basic.
const FORCE_PLAINTEXT = process.env.ISKORKA_FORCE_PLAINTEXT_SECRETS === '1';

// Only the asynchronous safeStorage API: the synchronous one is deprecated and
// goes away in Electron 46. A value safeStorage asks to
// re-encrypt is re-encrypted by the next save.
export const electronSecrets: Secrets = {
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
  keyringMissing: () => FORCE_PLAINTEXT || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
};
