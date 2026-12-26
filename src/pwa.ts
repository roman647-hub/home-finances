import { registerSW } from 'virtual:pwa-register';

export function registerPWA(onInstalled: () => void, onUpdate: () => void, onError: () => void) {
  if (!import.meta.env.PROD) return async (_reloadPage?: boolean) => {};
  return registerSW({
    immediate: true,
    onOfflineReady: onInstalled,
    onNeedRefresh: onUpdate,
    onRegisterError: onError,
  });
}

export async function checkOfflineCache(): Promise<boolean> {
  if (!('serviceWorker' in navigator) || !('caches' in window) || !navigator.serviceWorker.controller) return false;
  try {
    const base = new URL(import.meta.env.BASE_URL, location.origin);
    const listResponse = await caches.match(new URL('offline-assets.json', base).href, { ignoreSearch: true });
    if (!listResponse) return false;
    const assets: string[] = await listResponse.json();
    const matches = await Promise.all(['index.html', ...assets].map(asset =>
      caches.match(new URL(asset, base).href, { ignoreSearch: true })));
    return matches.every(Boolean);
  } catch { return false; }
}
