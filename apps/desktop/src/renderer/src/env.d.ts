/// <reference types="vite/client" />

import type { IskorkaApi } from '../../shared/ipc.ts';

declare global {
  interface Window {
    iskorka: IskorkaApi;
  }
}
