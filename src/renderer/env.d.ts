import type { LingHueApi } from '../preload/api';

declare global {
  interface Window {
    api: LingHueApi;
  }
}

export {};
