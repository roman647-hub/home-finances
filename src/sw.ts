/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { readShareRequest, ShareInbox, SHARE_TTL } from './share-intake';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: { url: string; revision: string | null }[] };
const base = new URL('./', self.registration.scope);
const inbox = new ShareInbox();

// Register before Workbox. POST never falls through to GitHub Pages/network.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  event.respondWith((async () => {
    if (url.pathname !== new URL('receive-share', base).pathname || url.search) return new Response('Local POST only', { status: 400 });
    const target = new URL('./', base);
    try {
      const id = inbox.put(await readShareRequest(event.request));
      target.searchParams.set('share', id);
      setTimeout(() => inbox.expire(), SHARE_TTL + 1000);
    } catch {
      // Generic reason only. No raw text, filenames, query strings or exception logs.
      target.searchParams.set('share-error', 'invalid');
    }
    return new Response(null, { status: 303, headers: { Location: target.href, 'Cache-Control': 'no-store' } });
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') { void self.skipWaiting(); return; }
  const client = event.source as Client | null;
  const port = event.ports[0];
  if (!client || !port || !client.id || !client.url) return;
  const url = new URL(client.url);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  const { type, id } = event.data ?? {};
  if (typeof id !== 'string' || !/^[a-f\d-]{36}$/i.test(id)) return;
  if (type === 'TAKE_SHARE') port.postMessage({ payload: inbox.take(id, client.id) });
  if (type === 'ACK_SHARE') { inbox.ack(id, client.id); port.postMessage({ ok: true }); }
});

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html')));
clientsClaim();
