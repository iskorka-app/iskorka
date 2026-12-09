// Global environment variables: `process.env` of every draft and
// every engine. Main keeps the values; the renderer sees names, and a value
// only when the user asks to show it.

export const ENVIRONMENT_STATUS_CHANNEL = 'environment:status';
export const ENVIRONMENT_REVEAL_CHANNEL = 'environment:reveal';
export const ENVIRONMENT_SET_CHANNEL = 'environment:set';
export const ENVIRONMENT_REMOVE_CHANNEL = 'environment:remove';
export const ENVIRONMENT_KEEP_IN_MEMORY_CHANNEL = 'environment:keep-in-memory';

export const VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MAX_VARIABLE_VALUE_LENGTH = 32_768;
export const MAX_VARIABLES = 500;

export interface EnvironmentStatus {
  names: string[];
  /** No system keyring (Linux basic_text): values on disk are not really encrypted. */
  keyringMissing: boolean;
  /** The user chose not to save values to disk; they last until the app quits. */
  keepInMemory: boolean;
  /**
   * The saved variables could not be decrypted at this start (the keyring was
   * reset, or the app was renamed and its keychain entry with it): the file
   * they were moved to, next to environment.json.
   */
  keptAside?: string;
}
